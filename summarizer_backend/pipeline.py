import os
import uuid
import json
from urllib.parse import urlparse, parse_qs
from sqlmodel import Session, select
from pytubefix import YouTube
from faster_whisper import WhisperModel
import ollama

from summarizer_backend.models import Video, VideoSegment, UserVideo, ChatMessage
from summarizer_backend.database import engine

EMBED_MODEL = "nomic-embed-text"
MODEL_NAME = "llama3.1:8b"

# Global dictionary to track progress of each video
processing_status = {}

def get_video_id(url: str) -> str:
    parsed_url = urlparse(url)
    if parsed_url.hostname == 'youtu.be':
        return parsed_url.path[1:]
    if parsed_url.hostname in ('www.youtube.com', 'youtube.com'):
        if parsed_url.path == '/watch':
            p = parse_qs(parsed_url.query)
            return p.get('v', [None])[0]
        if parsed_url.path.startswith('/embed/'):
            return parsed_url.path.split('/')[2]
        if parsed_url.path.startswith('/v/'):
            return parsed_url.path.split('/')[2]
    return "unknown"

def process_video_task(url: str, user_id: uuid.UUID, video_id: str, cloud_api_key: str = None, cloud_model_name: str = None):
    """
    Runs in the background. Tracks status dynamically.
    """
    with Session(engine) as session:
        processing_status[video_id] = {"status": "processing", "stage": "Checking library..."}
        try:
            # 1. Deduplication check
            existing_video = session.get(Video, video_id)
            if existing_video:
                uv_link = session.get(UserVideo, (user_id, video_id))
                if not uv_link:
                    uv_link = UserVideo(user_id=user_id, video_id=video_id)
                    session.add(uv_link)
                    
                    # Also copy the summary as the first chat message for this user
                    summary_msg = ChatMessage(user_id=user_id, video_id=video_id, role="assistant", content=existing_video.summary)
                    session.add(summary_msg)
                    
                    session.commit()
                processing_status[video_id] = {"status": "completed", "stage": "Done (Cached)"}
                return

            # 2. Download and Metadata Extraction
            processing_status[video_id]["stage"] = "Downloading audio..."
            yt = YouTube(url)
            title = yt.title
            
            import yt_dlp
            chapters_text = ""
            try:
                ydl_opts = {'quiet': True, 'extract_flat': True}
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(url, download=False)
                    chapters = info.get('chapters')
                    if chapters:
                        chapters_text = "Here are the official chapters/timestamps for this video:\n"
                        for chapter in chapters:
                            start_s = chapter.get('start_time', 0)
                            chapters_text += f"- [{int(start_s)//60}m {start_s%60:.2f}s] {chapter.get('title')}\n"
                        chapters_text += "\n"
            except Exception as e:
                print(f"Failed to extract chapters: {e}")
            
            workspace = f"tmp_{video_id}"
            os.makedirs(workspace, exist_ok=True)
            audio_path = os.path.join(workspace, "audio.mp3")
            segments_path = os.path.join(workspace, "segments.json")

            if not os.path.exists(audio_path):
                audio_stream = yt.streams.get_audio_only()
                audio_stream.download(output_path=workspace, filename="audio.mp3")

            # Transcribe
            processing_status[video_id]["stage"] = "Transcribing audio (this may take a while)..."
            if os.path.exists(segments_path):
                with open(segments_path, "r") as f:
                    segments_data = json.load(f)
            else:
                model = WhisperModel("base", device="cpu", compute_type="int8")
                segments_gen, _ = model.transcribe(audio_path)
                segments_data = [{"start": s.start, "text": s.text} for s in list(segments_gen)]
                with open(segments_path, "w") as f:
                    json.dump(segments_data, f)

            transcript_text = " ".join([f"[{int(s['start'])//60}m {s['start']%60:.2f}s]\n {s['text'].strip()}\n" for s in segments_data])
            
            processing_status[video_id]["stage"] = "Generating summary with LLM..."
            system_message = (
                "You are a world-class content analyst. Your goal is to transform a messy "
                "video transcript into a professional intelligence report. "
                "Structure your response exactly like this:\n"
                "1. **TL;DR**: A 2-sentence executive summary.\n"
                "2. **Key Takeaways**: 5 high-impact bullet points.\n"
                "3. **Technical Breakdown**: A detailed analysis of the methods or data discussed.\n"
                "4. **Action Items**: What should the viewer do next?\n\n"
                f"{chapters_text}"
            )
            
            if cloud_api_key and cloud_model_name:
                import litellm
                processing_status[video_id]["stage"] = f"Generating summary with Cloud LLM ({cloud_model_name})..."
                try:
                    # litellm requires the API key to be set in the environment or passed directly
                    # For gemini, format is gemini/gemini-1.5-pro, openai is gpt-4o, etc.
                    os.environ[f"{cloud_model_name.split('/')[0].upper()}_API_KEY"] = cloud_api_key
                    # Fallback generic key setting
                    os.environ["GEMINI_API_KEY"] = cloud_api_key
                    os.environ["OPENAI_API_KEY"] = cloud_api_key
                    os.environ["ANTHROPIC_API_KEY"] = cloud_api_key
                    
                    response = litellm.completion(
                        model=cloud_model_name,
                        messages=[
                            {'role': 'system', 'content': system_message},
                            {'role': 'user', 'content': f"Analyze this transcript:\n\n{transcript_text}"}
                        ],
                        api_key=cloud_api_key
                    )
                    summary_text = response.choices[0].message.content
                except Exception as e:
                    print(f"Cloud LLM failed, falling back to local: {e}")
                    processing_status[video_id]["stage"] = "Generating summary with Local LLM (Fallback)..."
                    response = ollama.chat(model=MODEL_NAME, messages=[
                        {'role': 'system', 'content': system_message},
                        {'role': 'user', 'content': f"Analyze this transcript:\n\n{transcript_text}"}
                    ])
                    summary_text = getattr(response, "message", response.get("message")).content if hasattr(response, "message") else response['message']['content']
            else:
                response = ollama.chat(model=MODEL_NAME, messages=[
                    {'role': 'system', 'content': system_message},
                    {'role': 'user', 'content': f"Analyze this transcript:\n\n{transcript_text}"}
                ])
                summary_text = getattr(response, "message", response.get("message")).content if hasattr(response, "message") else response['message']['content']

            # 3. Persist Video Metadata FIRST to satisfy foreign key constraints
            processing_status[video_id]["stage"] = "Saving metadata..."
            new_video = Video(id=video_id, title=title, summary=summary_text)
            session.add(new_video)
            session.commit() # Commit video first!
            
            # Now add UserVideo link
            uv_link = UserVideo(user_id=user_id, video_id=video_id)
            session.add(uv_link)

            # Insert Summary as First Chat Message!
            summary_msg = ChatMessage(user_id=user_id, video_id=video_id, role="assistant", content=summary_text)
            session.add(summary_msg)
            session.commit()

            # 4. Process Embeddings (only if they don't exist)
            existing_segments = session.exec(select(VideoSegment).where(VideoSegment.video_id == video_id)).first()
            if not existing_segments:
                processing_status[video_id]["stage"] = "Generating vector embeddings..."
                all_texts = [f"[{int(s['start'])//60}m {s['start']%60:.2f}s]\n {s['text'].strip()}\n" for s in segments_data]
                batch_size = 50
                all_vectors = []
                
                for i in range(0, len(all_texts), batch_size):
                    processing_status[video_id]["stage"] = f"Embedding batch {i//batch_size + 1}..."
                    batch = all_texts[i:i + batch_size]
                    embed_response = ollama.embed(model=EMBED_MODEL, input=batch)
                    all_vectors.extend(embed_response.embeddings if hasattr(embed_response, "embeddings") else embed_response['embeddings'])

                processing_status[video_id]["stage"] = "Saving vectors to database..."
                for segment, vector in zip(segments_data, all_vectors):
                    seg = VideoSegment(
                        video_id=video_id,
                        start_time=segment['start'],
                        text=segment['text'].strip(),
                        embedding=vector
                    )
                    session.add(seg)

                session.commit()
            
            # 5. Cleanup
            processing_status[video_id]["stage"] = "Cleaning up..."
            try:
                os.remove(audio_path)
                os.remove(segments_path)
                os.rmdir(workspace)
            except Exception:
                pass

            processing_status[video_id] = {"status": "completed", "stage": "Done"}

        except Exception as e:
            session.rollback()
            processing_status[video_id] = {"status": "error", "stage": f"Error: {str(e)}"}