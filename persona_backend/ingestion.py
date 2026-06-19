import os
import uuid
import subprocess
from sqlmodel import Session
from fastapi import UploadFile
import ollama

from summarizer_backend.database import engine
from summarizer_backend.models import Persona, PersonaSource, PdfDocument, PdfSegment
from summarizer_backend.pipeline import get_video_id

EMBED_MODEL = "nomic-embed-text"

def extract_voice_sample(persona: Persona, youtube_url: str, start_time: str, duration: int = 10) -> str:
    """
    Downloads audio from YouTube and clips a specific segment for voice cloning.
    start_time format: "MM:SS" or "HH:MM:SS"
    """
    safe_name = "".join(c for c in persona.name if c.isalnum() or c in " _-").strip().replace(" ", "_")
    persona_dir = f"persona_backend/data/{safe_name}_{persona.id}"
    os.makedirs(persona_dir, exist_ok=True)
    
    output_wav = os.path.join(persona_dir, "voice.wav")
    
    # Use yt-dlp to get the best audio URL directly without downloading the whole file
    # Then use ffmpeg to download only the specific clip
    cmd = [
        "yt-dlp",
        "-f", "bestaudio",
        "-g",
        youtube_url
    ]
    
    try:
        audio_url = subprocess.check_output(cmd, text=True).strip()
        
        # Now use ffmpeg to clip it
        ffmpeg_cmd = [
            "ffmpeg",
            "-y", # overwrite
            "-ss", start_time,
            "-i", audio_url,
            "-t", str(duration),
            "-c:a", "pcm_s16le", # Convert to standard 16-bit WAV (best for TTS)
            "-ar", "22050", # 22kHz sample rate
            "-ac", "1", # Mono
            output_wav
        ]
        
        subprocess.run(ffmpeg_cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        
        # Transcribe the extracted voice sample to create the reference text for NeuTTS
        from faster_whisper import WhisperModel
        model = WhisperModel("base", device="cpu", compute_type="int8")
        segments_gen, _ = model.transcribe(output_wav)
        ref_text = " ".join([s.text.strip() for s in segments_gen])
        
        output_txt = os.path.join(persona_dir, "voice.txt")
        with open(output_txt, "w", encoding="utf-8") as f:
            f.write(ref_text)
        
        # Update Persona record
        with Session(engine) as session:
            db_persona = session.get(Persona, persona.id)
            db_persona.voice_sample_path = output_wav
            session.add(db_persona)
            session.commit()
            
        return output_wav
    except Exception as e:
        print(f"Error extracting voice: {e}")
        raise e

def process_pdf_document(persona: Persona, file: UploadFile):
    """
    Saves PDF, extracts text, chunks it, embeds it, and saves to DB.
    """
    safe_name = "".join(c for c in persona.name if c.isalnum() or c in " _-").strip().replace(" ", "_")
    persona_dir = f"persona_backend/data/{safe_name}_{persona.id}"
    os.makedirs(persona_dir, exist_ok=True)
    
    file_path = os.path.join(persona_dir, file.filename)
    
    # Save the file
    with open(file_path, "wb") as f:
        f.write(file.file.read())
        
    pdf_id = str(uuid.uuid4())
    
    with Session(engine) as session:
        # Create PDF Document record
        pdf_doc = PdfDocument(id=pdf_id, title=file.filename, file_path=file_path)
        session.add(pdf_doc)
        
        # Link to Persona
        source = PersonaSource(persona_id=persona.id, source_type="pdf", source_id=pdf_id, title=file.filename)
        session.add(source)
        
        # Parse and Chunk using Nutrient PDF-to-Markdown skill
        md_file_path = file_path + ".md"
        skill_script = os.path.abspath(".agents/skills/pdf-to-markdown/bin/pdf-to-markdown")
        skill_dir = os.path.abspath(".agents/skills/pdf-to-markdown")
        
        env = os.environ.copy()
        env["SKILL_DIR"] = skill_dir
        
        try:
            subprocess.run([skill_script, file_path, md_file_path], check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except subprocess.CalledProcessError as e:
            print(f"Error converting PDF to Markdown: {e}")
            raise e
            
        with open(md_file_path, "r", encoding="utf-8") as f:
            text = f.read()

        # Simple semantic chunking: split by markdown paragraphs/headers (double newline)
        chunks = [c.strip() for c in text.split('\n\n') if len(c.strip()) > 50]
        
        if not chunks:
            # Fallback: split by arbitrary length if no clear paragraphs
            words = text.split()
            chunks = [' '.join(words[j:j+100]) for j in range(0, len(words), 100)]
            
        for chunk in chunks:
            embed_resp = ollama.embed(model=EMBED_MODEL, input=chunk)
            vector = embed_resp.embeddings[0] if hasattr(embed_resp, "embeddings") else embed_resp['embeddings'][0]
            
            segment = PdfSegment(
                pdf_id=pdf_id,
                page_number=0, # Markdown parsing loses strict pagination but retains structure
                text=chunk,
                embedding=vector
            )
            session.add(segment)
            
        session.commit()
    return pdf_id

def process_epub_document(persona: Persona, file: UploadFile):
    """
    Saves EPUB, extracts HTML to Markdown, chunks it, embeds it, and saves to DB.
    We reuse the PdfDocument and PdfSegment models to store book/article data.
    """
    import ebooklib
    from ebooklib import epub
    from markdownify import markdownify as md
    
    safe_name = "".join(c for c in persona.name if c.isalnum() or c in " _-").strip().replace(" ", "_")
    persona_dir = f"persona_backend/data/{safe_name}_{persona.id}"
    os.makedirs(persona_dir, exist_ok=True)
    
    file_path = os.path.join(persona_dir, file.filename)
    
    with open(file_path, "wb") as f:
        f.write(file.file.read())
        
    doc_id = str(uuid.uuid4())
    
    with Session(engine) as session:
        # Create Document record (reusing PdfDocument)
        doc = PdfDocument(id=doc_id, title=file.filename, file_path=file_path)
        session.add(doc)
        
        # Link to Persona
        source = PersonaSource(persona_id=persona.id, source_type="epub", source_id=doc_id, title=file.filename)
        session.add(source)
        
        # Parse EPUB
        book = epub.read_epub(file_path)
        full_markdown = ""
        for item in book.get_items_of_type(ebooklib.ITEM_DOCUMENT):
            try:
                html_content = item.get_body_content().decode('utf-8', errors='ignore')
                # Convert HTML to Markdown
                markdown_content = md(html_content, heading_style="ATX")
                full_markdown += markdown_content + "\n\n"
            except Exception as e:
                print(f"Skipping a chapter due to error: {e}")
                
        # Semantic chunking
        chunks = [c.strip() for c in full_markdown.split('\n\n') if len(c.strip()) > 50]
        
        if not chunks:
            words = full_markdown.split()
            chunks = [' '.join(words[j:j+100]) for j in range(0, len(words), 100)]
            
        for chunk in chunks:
            embed_resp = ollama.embed(model=EMBED_MODEL, input=chunk)
            vector = embed_resp.embeddings[0] if hasattr(embed_resp, "embeddings") else embed_resp['embeddings'][0]
            
            segment = PdfSegment(
                pdf_id=doc_id,
                page_number=0, 
                text=chunk,
                embedding=vector
            )
            session.add(segment)
            
        session.commit()
    return doc_id
