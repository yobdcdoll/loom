import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from duration import parse_duration


class TestParseDuration(unittest.TestCase):
    def test_single_units(self):
        self.assertEqual(parse_duration("45s"), 45)
        self.assertEqual(parse_duration("2m"), 120)
        self.assertEqual(parse_duration("1h"), 3600)

    def test_compound(self):
        self.assertEqual(parse_duration("1h30m"), 5400)
        self.assertEqual(parse_duration("1h2m3s"), 3723)
        self.assertEqual(parse_duration("90s"), 90)
        self.assertEqual(parse_duration("2h0m5s"), 7205)

    def test_zero(self):
        self.assertEqual(parse_duration("0s"), 0)
        self.assertEqual(parse_duration("0h0m"), 0)

    def test_whitespace_tolerated(self):
        self.assertEqual(parse_duration(" 2m 5s "), 125)
        self.assertEqual(parse_duration("1h\t30m"), 5400)

    def test_invalid_raises_value_error(self):
        invalid = [
            "",
            "   ",
            "1",
            "h",
            "1x",
            "1H",
            "1.5h",
            "-5s",
            "+5s",
            "1h30",
            "1h1h",
            "1m1h",
            "1h 1h",
            "1 h",
            "5s3m",
            "1h_30m",
        ]
        for text in invalid:
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    parse_duration(text)


if __name__ == "__main__":
    unittest.main()
