"""Unit tests for security primitives."""
from app.security import (RateLimiter, hash_password, valid_username,
                          validate_password_strength, verify_password)


def test_password_hash_roundtrip():
    h = hash_password("correct horse battery staple")
    assert verify_password("correct horse battery staple", h)
    assert not verify_password("wrong", h)
    assert not verify_password("correct horse battery staple", None)
    assert not verify_password("x", "garbage")


def test_password_strength():
    assert validate_password_strength("short")
    assert validate_password_strength("password")
    assert validate_password_strength("") != []
    assert validate_password_strength("a-very-fine-passphrase-123") == []


def test_username_validation():
    assert valid_username("alice")
    assert valid_username("alice.cooper@example.com")
    assert not valid_username("../evil")
    assert not valid_username("a b")
    assert not valid_username("")


def test_rate_limiter():
    rl = RateLimiter()
    assert rl.allow("k", 2, 60)
    assert rl.allow("k", 2, 60)
    assert not rl.allow("k", 2, 60)
    assert rl.allow("other", 2, 60)
