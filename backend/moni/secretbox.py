from cryptography.fernet import Fernet, MultiFernet

_BAD_KEY = "MONI_SECRET_KEY is invalid (expected a Fernet key, optionally comma-separated)"


class SecretError(Exception):
    pass


def generate_key() -> str:
    return Fernet.generate_key().decode()


class SecretBox:
    """The first key encrypts, all keys decrypt (rotation)."""

    def __init__(self, key_spec: str):
        try:
            self._f = MultiFernet([Fernet(k.strip()) for k in key_spec.split(",")])
        except Exception:  # library error messages could contain the key
            raise ValueError(_BAD_KEY) from None

    def encrypt(self, plaintext: str) -> str:
        try:
            data = plaintext.encode()
        except Exception:
            data = None
        if data is None:  # outside of except: otherwise the exception carries the plaintext as __context__
            raise ValueError("Secret cannot be stored") from None
        return self._f.encrypt(data).decode()

    def decrypt(self, token: str) -> str:
        try:
            text = self._f.decrypt(token.encode()).decode()
        except Exception:  # InvalidToken, wrong type, broken UTF-8
            text = None
        if text is None:  # outside of except: __context__ stays empty
            raise SecretError("Secret cannot be decrypted") from None
        return text

    def rotate(self, token: str) -> str:
        try:
            return self._f.rotate(token.encode()).decode()
        except Exception:
            raise SecretError("Secret cannot be decrypted") from None
