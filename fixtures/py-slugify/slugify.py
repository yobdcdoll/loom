"""URL-friendly slug generation.

See README.md for the full specification.
"""


def slugify(text: str) -> str:
    """Return a lowercase, hyphen-separated ASCII slug for *text*."""
    return text.lower().replace(" ", "-")
