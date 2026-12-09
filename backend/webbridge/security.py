import hashlib
import secrets

def new_client_key():
    return "wb_client_" + secrets.token_urlsafe(32)

def digest_key(key: str):
    return hashlib.sha256(key.encode("utf-8")).hexdigest()

def matches(secret: str, expected: str):
    return secrets.compare_digest(secret.encode("utf-8"), expected.encode("utf-8"))
