import { extract as md } from './extract-md.js';
import { extract as html } from './extract-html.js';
import { extract as pdf } from './extract-pdf.js';
import { extract as docx } from './extract-docx.js';
import { extract as xlsx } from './extract-xlsx.js';
import { extract as pptx } from './extract-pptx.js';
import { extract as eml } from './extract-eml.js';

export const DOC_EXTRACTORS = { md, html, pdf, docx, xlsx, pptx, eml };
