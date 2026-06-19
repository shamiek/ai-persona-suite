import os
from sqlmodel import SQLModel, create_engine, Session
from sqlalchemy import text
from summarizer_backend.models import *

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql+psycopg://myuser:mypassword@localhost:5432/videosummarizer")

engine = create_engine(DATABASE_URL)

def init_db():
    with engine.connect() as conn:
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        conn.commit()
    SQLModel.metadata.create_all(engine)

def get_session():
    with Session(engine) as session:
        yield session