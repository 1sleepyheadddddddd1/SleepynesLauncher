import { describe, expect, it } from 'vitest';
import { htmlToBlocks } from '../../src/main/net/news';
import { chooseModVersion, type ModrinthVersion } from '../../src/main/mods/modpack';

describe('patch notes HTML to text', () => {
  it('splits unclosed <p>/<li> tags the way Mojang publishes them', () => {
    const html = "<p>It's chilly!<p>Stay cool<h1>New Features</h1><ul><li>Added Snow Bricks<li>Cold Cube</ul>";
    expect(htmlToBlocks(html)).toEqual([
      { kind: 'p', text: "It's chilly!" },
      { kind: 'p', text: 'Stay cool' },
      { kind: 'h', text: 'New Features' },
      { kind: 'li', text: 'Added Snow Bricks' },
      { kind: 'li', text: 'Cold Cube' },
    ]);
  });

  it('never passes markup through: scripts and handlers become inert text or disappear', () => {
    const blocks = htmlToBlocks('<p>Hi<script>alert(1)</script><img src=x onerror=alert(2)><a href="javascript:x">link</a>');
    const text = blocks.map((b) => b.text).join(' ');
    expect(text).not.toMatch(/<|onerror|javascript:/);
    expect(text).toContain('link');
  });

  it('decodes entities, including numeric ones', () => {
    expect(htmlToBlocks('<p>A &amp; B &lt;3 &#8217; &#x2603;')[0]!.text).toBe('A & B <3 ’ ☃');
  });

  it('bounds the output', () => {
    expect(htmlToBlocks('<p>x'.repeat(1000)).length).toBe(400);
  });
});

const v = (version_type: ModrinthVersion['version_type']): ModrinthVersion => ({ id: 'aaaaaaaa', project_id: 'p', version_type, date_published: '', featured: false, files: [] });

describe('mod version policy', () => {
  it('prefers the newest stable release by default', () => {
    expect(chooseModVersion([v('beta'), v('release'), v('alpha')])?.version_type).toBe('release');
  });
  it('falls back to a beta when no release exists, never to an alpha', () => {
    expect(chooseModVersion([v('alpha'), v('beta')])?.version_type).toBe('beta');
    expect(chooseModVersion([v('alpha')])).toBeUndefined();
  });
  it('takes the newest build of any type when pre-releases are allowed', () => {
    expect(chooseModVersion([v('alpha'), v('release')], true)?.version_type).toBe('alpha');
  });
});
