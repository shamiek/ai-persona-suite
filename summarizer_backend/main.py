from contextlib import asynccontextmanager
from fastapi import FastAPI, Depends, HTTPException, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from sqlmodel import Session, select
from typing import List, Optional
from pydantic import BaseModel
import uuid
import ollama

from summarizer_backend.database import init_db, get_session
from summarizer_backend.models import User, Video, UserVideo, ChatMessage, VideoSegment
from summarizer_backend.pipeline import process_video_task, get_video_id, processing_status, EMBED_MODEL, MODEL_NAME

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Initialize database on startup
    init_db()
    # Create a default user for prototyping
    with next(get_session()) as session:
        default_user = session.exec(select(User).where(User.username == "default_user")).first()
        if not default_user:
            default_user = User(username="default_user")
            session.add(default_user)
            session.commit()
    yield

app = FastAPI(lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- Schemas ---
class ProcessRequest(BaseModel):
    url: str
    user_id: uuid.UUID
    cloud_api_key: Optional[str] = None
    cloud_model_name: Optional[str] = None

class ChatRequest(BaseModel):
    content: str
    model_name: str = MODEL_NAME

class ChatResponse(BaseModel):
    role: str
    content: str

class VideoResponse(BaseModel):
    id: str
    title: str
    summary: Optional[str] = None

# --- Endpoints ---

@app.get("/")
def read_root():
    return {"message": "Video Summarizer API is running"}

@app.get("/api/users", response_model=List[User])
def get_users(session: Session = Depends(get_session)):
    return session.exec(select(User)).all()

@app.post("/api/videos/process")
def api_process_video(req: ProcessRequest, background_tasks: BackgroundTasks):
    try:
        video_id = get_video_id(req.url)
        if not video_id or video_id == "unknown":
            raise HTTPException(status_code=400, detail="Invalid YouTube URL")
        
        # Start the background processing task
        background_tasks.add_task(process_video_task, req.url, req.user_id, video_id, req.cloud_api_key, req.cloud_model_name)
        
        return {"status": "accepted", "video_id": video_id}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.get("/api/videos/{video_id}/status")
def get_video_status(video_id: str):
    status_info = processing_status.get(video_id, {"status": "unknown", "stage": "Waiting to start..."})
    return status_info

@app.get("/api/users/{user_id}/videos", response_model=List[VideoResponse])
def get_user_videos(user_id: uuid.UUID, session: Session = Depends(get_session)):
    # Join UserVideo and Video
    statement = select(Video).join(UserVideo).where(UserVideo.user_id == user_id)
    videos = session.exec(statement).all()
    return videos

@app.get("/api/videos/{video_id}/summary", response_model=VideoResponse)
def get_video_summary(video_id: str, session: Session = Depends(get_session)):
    video = session.get(Video, video_id)
    if not video:
        raise HTTPException(status_code=404, detail="Video not found")
    return video

@app.get("/api/users/{user_id}/videos/{video_id}/chat", response_model=List[ChatResponse])
def get_chat_history(user_id: uuid.UUID, video_id: str, session: Session = Depends(get_session)):
    statement = select(ChatMessage).where(
        ChatMessage.user_id == user_id,
        ChatMessage.video_id == video_id
    ).order_by(ChatMessage.created_at)
    return session.exec(statement).all()

@app.post("/api/users/{user_id}/videos/{video_id}/chat", response_model=ChatResponse)
def chat_with_video(user_id: uuid.UUID, video_id: str, req: ChatRequest, session: Session = Depends(get_session)):
    video = session.get(Video, video_id)
    if not video:
        raise HTTPException(status_code=404, detail="Video not found")

    # Save user message
    user_msg = ChatMessage(user_id=user_id, video_id=video_id, role="user", content=req.content)
    session.add(user_msg)

    # 1. Embed user query
    query_embed_resp = ollama.embed(model=EMBED_MODEL, input=req.content)
    query_vector = query_embed_resp.embeddings[0] if hasattr(query_embed_resp, "embeddings") else query_embed_resp['embeddings'][0]

    # 2. Vector Search (RAG) using pgvector
    # Find the top 5 most similar segments for this specific video
    statement = select(VideoSegment).where(
        VideoSegment.video_id == video_id
    ).order_by(VideoSegment.embedding.cosine_distance(query_vector)).limit(5)
    
    similar_segments = session.exec(statement).all()
    
    # Sort chronologically to help the LLM understand the sequence of events
    similar_segments.sort(key=lambda seg: seg.start_time)
    
    context = "\n".join([f"[{int(seg.start_time)//60}m {seg.start_time%60:.2f}s] {seg.text}" for seg in similar_segments])

    # 3. Generate response using Ollama
    system_prompt = (
        f"You are an assistant answering questions about the video titled: '{video.title}'. "
        f"Use the following transcribed excerpts as your only source of truth. Each excerpt begins with its timestamp.\n"
        f"If the user asks for a timestamp, use these exactly as provided.\n\n{context}"
    )

    response = ollama.chat(model=req.model_name, messages=[
        {'role': 'system', 'content': system_prompt},
        {'role': 'user', 'content': req.content}
    ])
    
    bot_content = getattr(response, "message", response.get("message")).content if hasattr(response, "message") else response['message']['content']

    # Save bot message
    bot_msg = ChatMessage(user_id=user_id, video_id=video_id, role="assistant", content=bot_content)
    session.add(bot_msg)
    session.commit()

    return {"role": "assistant", "content": bot_content}
