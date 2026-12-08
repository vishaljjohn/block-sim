import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { readPptx, pptxToPdf } from '../../src/lib/pptx';

// a 1×1 PNG
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

function deck(): Uint8Array {
  const rel = (id: string, target: string) => `<Relationship Id="${id}" Type="x" Target="${target}"/>`;
  return zipSync({
    'ppt/presentation.xml': strToU8('<p:presentation><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    'ppt/_rels/presentation.xml.rels': strToU8(`<Relationships>${rel('rId2', 'slides/slide1.xml')}${rel('rId3', 'slides/slide2.xml')}</Relationships>`),
    'ppt/slides/slide1.xml': strToU8('<p:sld><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="1000000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="2400"/><a:t>1. An invented stem &amp; more?</a:t></a:r></a:p><a:p><a:r><a:t>A) One</a:t></a:r></a:p></p:txBody></p:sp></p:sld>'),
    'ppt/slides/slide2.xml': strToU8('<p:sld><p:pic><p:nvPicPr><a:extLst><a:ext uri="{x}"/></a:extLst></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/></p:blipFill><p:spPr><a:xfrm><a:off x="12700" y="25400"/><a:ext cx="127000" cy="254000"/></a:xfrm></p:spPr></p:pic></p:sld>'),
    'ppt/slides/_rels/slide2.xml.rels': strToU8(`<Relationships>${rel('rId1', '../media/image1.png')}</Relationships>`),
    'ppt/media/image1.png': PNG,
  });
}

describe('PowerPoint import', () => {
  it('reads slides in presentation order with their pictures and text', () => {
    const r = readPptx(deck());
    expect([r.width, r.height]).toEqual([720, 540]);
    expect(r.slides.map((s) => s.map((i) => i.kind).join())).toEqual(['img', 'text']);
    const pic = r.slides[0][0];
    expect(pic.kind === 'img' && pic.box).toEqual({ x: 1, y: 2, w: 10, h: 20 });
    const txt = r.slides[1][0];
    expect(txt.kind === 'text' && txt.paras.map((p) => p.text)).toEqual(['1. An invented stem & more?', 'A) One']);
  });
  it('makes one PDF page per slide', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const pdf = await PDFDocument.load(await pptxToPdf(deck(), 'Invented deck'));
    expect(pdf.getPageCount()).toBe(2);
  });
  it('a file that is not a presentation says so', () => {
    expect(() => readPptx(zipSync({ 'a.txt': strToU8('x') }))).toThrow(/not a PowerPoint/);
  });
});
