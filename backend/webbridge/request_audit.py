"""Private, bounded diagnostic transcript storage; never served by the API."""
import json
import logging
import os
from logging.handlers import RotatingFileHandler
from pathlib import Path
from datetime import datetime, timezone

_logger = logging.getLogger("webbridge.private_transcripts")
_logger.propagate = False
_logger.setLevel(logging.INFO)

def record(request_id, model, attempt, stage, **fields):
    try:
        if not _logger.handlers:
            directory = Path("/data/request-audit")
            directory.mkdir(mode=0o700, exist_ok=True)
            directory.chmod(0o700)
            path = directory / "transcripts.jsonl"
            fd = os.open(path, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600)
            os.close(fd)
            path.chmod(0o600)
            handler = RotatingFileHandler(path, maxBytes=10*1024*1024, backupCount=4, encoding="utf-8")
            _logger.addHandler(handler)
        _logger.info(json.dumps({"timestamp":datetime.now(timezone.utc).isoformat(),
            "request_id":request_id,"model":model,"attempt":attempt,"stage":stage,**fields},ensure_ascii=False))
    except Exception:
        logging.getLogger(__name__).warning("Private request audit unavailable")
