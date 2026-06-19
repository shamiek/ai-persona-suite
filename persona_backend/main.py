from contextlib import asynccontextmanager
from fastapi import FastAPI, Depends, HTTPException, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlmodel import Session, select
from typing import List, Optional
from pydantic import BaseModel
import uuid
import os
import shutil
import soundfile as sf

from summarizer_backend.database import get_session
from summarizer_backend.models import Persona

# Global TTS Engine
tts_engine = None

@asynccontextmanager
async def lifespan(app: FastAPI):
    global tts_engine
    # Ensure data directory exists
    os.makedirs("persona_backend/data", exist_ok=True)
    
    # Initialize NeuTTS (CPU, GGUF optimized)
    try:
        from neutts import NeuTTS
        print("Loading NeuTTS Engine...")
        tts_engine = NeuTTS(
            backbone_repo="neuphonic/neutts-nano", 
            backbone_device="cpu",
            codec_repo="neuphonic/neucodec",
            codec_device="cpu"
        )
        print("NeuTTS Loaded successfully.")
    except Exception as e:
        print(f"Warning: NeuTTS failed to load. Voice cloning will be disabled. Error: {e}")
        
    yield

app = FastAPI(lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Serve the data directory statically so the frontend can access voice samples if needed
app.mount("/data", StaticFiles(directory="persona_backend/data"), name="data")

# --- Schemas ---
class PersonaCreate(BaseModel):
    name: str
    description: Optional[str] = None
    system_prompt: str

class PersonaRead(BaseModel):
    id: uuid.UUID
    name: str
    description: Optional[str] = None
    system_prompt: str
    voice_sample_path: Optional[str] = None

from persona_backend.ingestion import extract_voice_sample, process_pdf_document
from summarizer_backend.models import PersonaSource, VideoSegment, PdfSegment, ChatMessage
import ollama

# --- Additional Schemas ---
class VoiceExtractRequest(BaseModel):
    youtube_url: str
    start_time: str
    duration: int = 10

class ChatRequest(BaseModel):
    content: str
    model_name: str = "llama3.1:8b"

class ChatResponse(BaseModel):
    role: str
    content: str
    audio_url: Optional[str] = None

# --- Endpoints ---

@app.get("/")
def read_root():
    return {"message": "AI Persona API is running"}

@app.post("/api/personas/{persona_id}/chat", response_model=ChatResponse)
def persona_chat(persona_id: uuid.UUID, req: ChatRequest, session: Session = Depends(get_session)):
    persona = session.get(Persona, persona_id)
    if not persona:
        raise HTTPException(status_code=404, detail="Persona not found")

    # 1. Embed user query
    from summarizer_backend.pipeline import EMBED_MODEL
    query_embed_resp = ollama.embed(model=EMBED_MODEL, input=req.content)
    query_vector = query_embed_resp.embeddings[0] if hasattr(query_embed_resp, "embeddings") else query_embed_resp['embeddings'][0]

    # 2. Federated Vector Search (Videos + PDFs linked to this Persona)
    # Get all source IDs for this persona
    sources = session.exec(select(PersonaSource).where(PersonaSource.persona_id == persona_id)).all()
    video_ids = [s.source_id for s in sources if s.source_type == "video"]
    pdf_ids = [s.source_id for s in sources if s.source_type == "pdf"]

    context_segments = []
    
    # Search Videos
    if video_ids:
        vid_statement = select(VideoSegment).where(VideoSegment.video_id.in_(video_ids)).order_by(VideoSegment.embedding.cosine_distance(query_vector)).limit(3)
        vid_segs = session.exec(vid_statement).all()
        for seg in vid_segs:
            context_segments.append(f"[Video: {seg.video_id} @ {int(seg.start_time)//60}m {seg.start_time%60:.2f}s] {seg.text}")

    # Search PDFs
    if pdf_ids:
        pdf_statement = select(PdfSegment).where(PdfSegment.pdf_id.in_(pdf_ids)).order_by(PdfSegment.embedding.cosine_distance(query_vector)).limit(3)
        pdf_segs = session.exec(pdf_statement).all()
        for seg in pdf_segs:
            context_segments.append(f"[PDF Page: {seg.page_number}] {seg.text}")

    context_str = "\n".join(context_segments)

    # 3. Generate response using Ollama
    system_prompt = (
        f"{persona.system_prompt}\n\n"
        f"You are the persona named: '{persona.name}'. Speak entirely in their voice and style.\n"
        f"Use the following excerpts from your books and podcasts as your knowledge base to answer the user.\n\n"
        f"{context_str}"
    )

    response = ollama.chat(model=req.model_name, messages=[
        {'role': 'system', 'content': system_prompt},
        {'role': 'user', 'content': req.content}
    ])
    
    bot_content = getattr(response, "message", response.get("message")).content if hasattr(response, "message") else response['message']['content']

    audio_url = None
    if tts_engine and persona.voice_sample_path and os.path.exists(persona.voice_sample_path):
        try:
            # Look for the transcribed voice.txt alongside the voice.wav
            voice_txt_path = persona.voice_sample_path.replace(".wav", ".txt")
            if os.path.exists(voice_txt_path):
                with open(voice_txt_path, "r", encoding="utf-8") as f:
                    ref_text = f.read().strip()
                
                # Encode reference audio
                ref_codes = tts_engine.encode_reference(persona.voice_sample_path)
                
                # Generate speech
                # Aggressively split long responses to absolutely guarantee we stay under the 2048 token limit
                import re
                import numpy as np
                
                # First, split by standard sentence endings or newlines
                raw_chunks = [s.strip() for s in re.split(r'(?<=[.!?\n]) +|\n', bot_content) if s.strip()]
                
                final_chunks = []
                for chunk in raw_chunks:
                    # If a chunk is > 200 chars, split it forcefully
                    while len(chunk) > 200:
                        # Find the last space within the first 200 chars
                        split_idx = chunk.rfind(' ', 0, 200)
                        if split_idx == -1: split_idx = 200
                        final_chunks.append(chunk[:split_idx])
                        chunk = chunk[split_idx:].strip()
                    if chunk:
                        final_chunks.append(chunk)

                all_wavs = []
                
                # Failsafe: Truncate reference text if it's absurdly long
                safe_ref_text = ref_text[:400]
                
                for sentence in final_chunks:
                    if len(sentence) > 2: # Ignore tiny artifacts
                        try:
                            wav = tts_engine.infer(sentence, ref_codes, safe_ref_text)
                            all_wavs.append(wav)
                        except Exception as e:
                            print(f"Skipped chunk due to TTS error: {e}")
                
                if all_wavs:
                    final_wav = np.concatenate(all_wavs)
                    
                    # Save the output audio
                    safe_name = "".join(c for c in persona.name if c.isalnum() or c in " _-").strip().replace(" ", "_")
                    audio_filename = f"response_{uuid.uuid4()}.wav"
                    output_path = os.path.join(f"persona_backend/data/{safe_name}_{persona.id}", audio_filename)
                    
                    sf.write(output_path, final_wav, 24000)
                    
                    # We mounted persona_backend/data to /data
                    audio_url = f"http://localhost:8001/data/{safe_name}_{persona.id}/{audio_filename}"
            else:
                print("Voice sample text not found, skipping TTS.")
        except Exception as e:
            print(f"TTS generation failed: {e}")

    return {"role": "assistant", "content": bot_content, "audio_url": audio_url}

@app.post("/api/personas/{persona_id}/voice")
def extract_voice(persona_id: uuid.UUID, req: VoiceExtractRequest, session: Session = Depends(get_session)):
    persona = session.get(Persona, persona_id)
    if not persona:
        raise HTTPException(status_code=404, detail="Persona not found")
    
    try:
        path = extract_voice_sample(persona, req.youtube_url, req.start_time, req.duration)
        return {"status": "success", "voice_sample_path": path}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.post("/api/personas/{persona_id}/pdf")
async def upload_pdf(persona_id: uuid.UUID, file: UploadFile = File(...), session: Session = Depends(get_session)):
    if not file.filename.endswith('.pdf'):
        raise HTTPException(status_code=400, detail="Only PDF files are supported")
        
    persona = session.get(Persona, persona_id)
    if not persona:
        raise HTTPException(status_code=404, detail="Persona not found")
        
    try:
        pdf_id = process_pdf_document(persona, file)
        return {"status": "success", "pdf_id": pdf_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/personas/{persona_id}/epub")
async def upload_epub(persona_id: uuid.UUID, file: UploadFile = File(...), session: Session = Depends(get_session)):
    if not file.filename.endswith('.epub'):
        raise HTTPException(status_code=400, detail="Only EPUB files are supported")
        
    persona = session.get(Persona, persona_id)
    if not persona:
        raise HTTPException(status_code=404, detail="Persona not found")
        
    try:
        from persona_backend.ingestion import process_epub_document
        doc_id = process_epub_document(persona, file)
        return {"status": "success", "doc_id": doc_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

from summarizer_backend.pipeline import get_video_id, process_video_task, processing_status
from summarizer_backend.models import Video, PersonaSource
from fastapi import BackgroundTasks

class VideoLinkRequest(BaseModel):
    youtube_urls: List[str]
    cloud_api_key: Optional[str] = None
    cloud_model_name: Optional[str] = None

@app.post("/api/personas/{persona_id}/video")
def link_video(persona_id: uuid.UUID, req: VideoLinkRequest, background_tasks: BackgroundTasks, session: Session = Depends(get_session)):
    persona = session.get(Persona, persona_id)
    if not persona:
        raise HTTPException(status_code=404, detail="Persona not found")
        
    processed_count = 0
    for url in req.youtube_urls:
        if not url.strip(): continue
        
        video_id = get_video_id(url.strip())
        if not video_id or video_id == "unknown":
            continue
            
        background_tasks.add_task(process_video_task, url.strip(), persona.id, video_id, req.cloud_api_key, req.cloud_model_name)
        
        source = session.exec(select(PersonaSource).where(PersonaSource.persona_id == persona.id, PersonaSource.source_id == video_id)).first()
        if not source:
            source = PersonaSource(
                persona_id=persona.id,
                source_type="video",
                source_id=video_id,
                title=url.strip()
            )
            session.add(source)
            session.commit()
            processed_count += 1
        
    return {"status": "accepted", "message": f"Queued {processed_count} videos"}

@app.post("/api/personas", response_model=PersonaRead)
def create_persona(persona: PersonaCreate, session: Session = Depends(get_session)):
    new_persona = Persona(
        name=persona.name,
        description=persona.description,
        system_prompt=persona.system_prompt
    )
    session.add(new_persona)
    session.commit()
    session.refresh(new_persona)
    
    # Create a dedicated directory for this persona's data
    safe_name = "".join(c for c in new_persona.name if c.isalnum() or c in " _-").strip().replace(" ", "_")
    os.makedirs(f"persona_backend/data/{safe_name}_{new_persona.id}", exist_ok=True)
    
    return new_persona

@app.get("/api/personas", response_model=List[PersonaRead])
def get_personas(session: Session = Depends(get_session)):
    return session.exec(select(Persona)).all()

@app.get("/api/personas/{persona_id}", response_model=PersonaRead)
def get_persona(persona_id: uuid.UUID, session: Session = Depends(get_session)):
    persona = session.get(Persona, persona_id)
    if not persona:
        raise HTTPException(status_code=404, detail="Persona not found")
    return persona

@app.delete("/api/personas/{persona_id}")
def delete_persona(persona_id: uuid.UUID, session: Session = Depends(get_session)):
    persona = session.get(Persona, persona_id)
    if not persona:
        raise HTTPException(status_code=404, detail="Persona not found")
    
    # Optional: Clean up persona data directory
    safe_name = "".join(c for c in persona.name if c.isalnum() or c in " _-").strip().replace(" ", "_")
    persona_dir = f"persona_backend/data/{safe_name}_{persona.id}"
    if os.path.exists(persona_dir):
        shutil.rmtree(persona_dir)

    session.delete(persona)
    session.commit()
    return {"status": "success", "message": "Persona deleted"}

@app.put("/api/personas/{persona_id}", response_model=PersonaRead)
def update_persona(persona_id: uuid.UUID, update_data: PersonaCreate, session: Session = Depends(get_session)):
    persona = session.get(Persona, persona_id)
    if not persona:
        raise HTTPException(status_code=404, detail="Persona not found")
        
    persona.name = update_data.name
    persona.description = update_data.description
    persona.system_prompt = update_data.system_prompt
    
    session.add(persona)
    session.commit()
    session.refresh(persona)
    return persona

@app.get("/api/personas/{persona_id}/sources")
def get_persona_sources(persona_id: uuid.UUID, session: Session = Depends(get_session)):
    sources = session.exec(select(PersonaSource).where(PersonaSource.persona_id == persona_id)).all()
    return sources
