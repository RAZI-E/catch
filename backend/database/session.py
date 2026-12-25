import os
from sqlalchemy import create_engine, text
from sqlalchemy.orm import declarative_base, sessionmaker
from backend.config import DATA_DIR

# Desktop app uses SQLite in the user's OS AppData folder
DEFAULT_SQLITE_PATH = DATA_DIR / "telemetry.db"
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{DEFAULT_SQLITE_PATH}").strip()

connect_args = {}
if DATABASE_URL.startswith("sqlite"):
    connect_args = {"check_same_thread": False, "timeout": 30}
else:
    connect_args = {"connect_timeout": 10}

try:
    engine = create_engine(
        DATABASE_URL,
        connect_args=connect_args,
        pool_pre_ping=True,
    )
except Exception as e:
    DATABASE_URL = f"sqlite:///{DEFAULT_SQLITE_PATH}"
    engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False}, pool_pre_ping=True)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()

def init_db():
    """Initializes tables in database and applies lightweight SQLite column migrations."""
    try:
        from backend.database import models  # ensure models are registered
        Base.metadata.create_all(bind=engine)

        # Lightweight column additions for SQLite if schema evolved
        if DATABASE_URL.startswith("sqlite"):
            with engine.begin() as conn:
                try:
                    conn.execute(text("PRAGMA journal_mode=WAL"))
                    conn.execute(text("PRAGMA busy_timeout=15000"))
                except Exception:
                    pass

                def add_col_if_missing(table, col, col_type):
                    try:
                        res = conn.execute(text(f"PRAGMA table_info({table})")).fetchall()
                        cols = [r[1] for r in res]
                        if cols and col not in cols:
                            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {col_type}"))
                    except Exception as ex:
                        pass

                add_col_if_missing("feedback_events", "session_id", "VARCHAR(64)")
                add_col_if_missing("feedback_events", "feedback_text", "TEXT")
                add_col_if_missing("feedback_events", "interpreted_rule", "TEXT")
                add_col_if_missing("feedback_events", "aspect", "VARCHAR(64)")
                add_col_if_missing("feedback_events", "action_taken", "VARCHAR(64)")
                add_col_if_missing("clip_outcomes", "label", "INTEGER DEFAULT 1")
                add_col_if_missing("clip_outcomes", "rating", "INTEGER")
                add_col_if_missing("clip_outcomes", "exported", "INTEGER DEFAULT 0")
                add_col_if_missing("learning_profiles", "model_weights_json", "TEXT DEFAULT '{}'")
                add_col_if_missing("learning_profiles", "lessons_count", "INTEGER DEFAULT 0")
                add_col_if_missing("learning_profiles", "labels_count", "INTEGER DEFAULT 0")
                add_col_if_missing("learning_profiles", "accuracy", "FLOAT DEFAULT 0.75")
                add_col_if_missing("learning_profiles", "updated_at", "DATETIME")
                add_col_if_missing("structured_logs", "cached_tokens", "INTEGER DEFAULT 0")
                add_col_if_missing("structured_logs", "audio_seconds", "FLOAT DEFAULT 0.0")
                add_col_if_missing("structured_logs", "estimated_usd", "FLOAT DEFAULT 0.0")
    except Exception as e:
        print(f"[DB] Table creation warning: {e}")

def get_db():
    """FastAPI dependency for obtaining a database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
