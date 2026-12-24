"""
Validation modules for Word document processing.
"""

import lxml.etree

from .base import BaseSchemaValidator
from .docx import DOCXSchemaValidator
from .pptx import PPTXSchemaValidator
from .redlining import RedliningValidator

lxml.etree.set_default_parser(
    lxml.etree.XMLParser(resolve_entities=False, no_network=True)
)

__all__ = [
    "BaseSchemaValidator",
    "DOCXSchemaValidator",
    "PPTXSchemaValidator",
    "RedliningValidator",
]
