import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from slugify import slugify


class TestSlugify(unittest.TestCase):
    def test_basic(self):
        self.assertEqual(slugify("Hello World"), "hello-world")

    def test_trims_and_collapses_whitespace(self):
        self.assertEqual(slugify("  Hello   World  "), "hello-world")
        self.assertEqual(slugify("Hello\tWorld\nAgain"), "hello-world-again")

    def test_underscores_are_separators(self):
        self.assertEqual(slugify("hello_world_again"), "hello-world-again")
        self.assertEqual(slugify("hello__world"), "hello-world")

    def test_drops_punctuation_and_symbols(self):
        self.assertEqual(slugify("Hello, World!"), "hello-world")
        self.assertEqual(slugify("BATON v2: Launch (beta) #1"), "baton-v2-launch-beta-1")

    def test_collapses_existing_hyphens(self):
        self.assertEqual(slugify("a--b -- c"), "a-b-c")
        self.assertEqual(slugify("-leading and trailing-"), "leading-and-trailing")

    def test_keeps_digits(self):
        self.assertEqual(slugify("Release 2026-12-29"), "release-2026-12-29")

    def test_empty_and_punctuation_only(self):
        self.assertEqual(slugify(""), "")
        self.assertEqual(slugify("   "), "")
        self.assertEqual(slugify("!!!  ???"), "")


if __name__ == "__main__":
    unittest.main()
