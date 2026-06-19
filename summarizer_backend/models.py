import uuid
from datetime import datetime, timezone
from typing import List, Optional
from sqlmodel import SQLModel, Field
from sqlalchemy import Column
from pgvector.sqlalchemy import Vector

class User(SQLModel, table=True):
    __tablename__ = "users"
    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    username: str = Field(unique=True, index=True)

class Video(SQLModel, table=True):
    __tablename__ = "videos"
    id: str = Field(primary_key=True, description="YouTube Video ID")
    title: str
    summary: Optional[str] = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

class UserVideo(SQLModel, table=True):
    __tablename__ = "user_videos"
    user_id: uuid.UUID = Field(foreign_key="users.id", primary_key=True)
    video_id: str = Field(foreign_key="videos.id", primary_key=True)

class VideoSegment(SQLModel, table=True):
    __tablename__ = "video_segments"
    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    video_id: str = Field(foreign_key="videos.id", index=True)
    start_time: float
    text: str
    embedding: List[float] = Field(sa_column=Column(Vector(768)))

class ChatMessage(SQLModel, table=True):
    __tablename__ = "chat_messages"
    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    user_id: uuid.UUID = Field(foreign_key="users.id", index=True)
    video_id: str = Field(foreign_key="videos.id", index=True)
    role: str = Field(description="'user' or 'assistant'")
    content: str
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

class Persona(SQLModel, table=True):
    __tablename__ = "personas"
    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    name: str = Field(index=True)
    description: Optional[str] = None
    system_prompt: str
    voice_sample_path: Optional[str] = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

class PersonaSource(SQLModel, table=True):
    __tablename__ = "persona_sources"
    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    persona_id: uuid.UUID = Field(foreign_key="personas.id", index=True)
    source_type: str = Field(description="'video' or 'pdf'")
    source_id: str = Field(index=True, description="Either videos.id or pdf_documents.id")
    title: str

class PdfDocument(SQLModel, table=True):
    __tablename__ = "pdf_documents"
    id: str = Field(primary_key=True, description="Unique ID for PDF")
    title: str
    file_path: str
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

class PdfSegment(SQLModel, table=True):
    __tablename__ = "pdf_segments"
    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    pdf_id: str = Field(foreign_key="pdf_documents.id", index=True)
    page_number: Optional[int] = None
    text: str
    embedding: List[float] = Field(sa_column=Column(Vector(768)))