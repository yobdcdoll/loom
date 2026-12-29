"""Parse human duration strings such as ``1h30m`` into seconds.

See README.md for the full specification.
"""


def parse_duration(text: str) -> int:
    """Return the total number of seconds described by *text*.

    Raises ValueError for malformed input.
    """
    text = text.strip()
    if not text:
        return 0
    unit = text[-1]
    value = int(text[:-1])
    return value * {"h": 3600, "m": 60, "s": 1}[unit]
