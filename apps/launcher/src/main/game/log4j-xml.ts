// Mojang's patched log configs make the game print its console output as log4j XML events. This turns
// them back into the plain "[time] [thread/LEVEL]: message" lines the console, ready detection and crash
// diagnostics read. Anything that isn't an event (Java's own output, mods printing directly) passes through.

const EVENT_START = /^\s*<log4j:Event\s/;
const EVENT_END = '</log4j:Event>';
const CDATA_START = '<![CDATA[';
const CDATA_END = ']]>';
// Stack traces fit easily; past this an event is broken, and showing raw text beats showing nothing.
const MAX_EVENT_CHARS = 1024 * 1024;

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decodeEntities = (s: string) => s.replace(/&(lt|gt|amp|quot|apos);/g, (_, name: string) => ENTITIES[name]!);

// Element content is CDATA sections with escaped text between them (that's how log4j writes a literal "]]>").
const decodeContent = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/g, (_, cdata?: string, text?: string) => cdata ?? decodeEntities(text ?? ''));

function formatEvent(xml: string): string[] | null {
  const tag = xml.slice(0, xml.indexOf('>'));
  const attr = (name: string) => decodeEntities(tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? '');
  const parts = new Map([...xml.matchAll(/<log4j:(Message|Throwable)>((?:<!\[CDATA\[[\s\S]*?\]\]>|[^<])*)<\/log4j:\1>/g)].map((m) => [m[1]!, decodeContent(m[2]!).trimEnd()]));
  const time = new Date(Number(attr('timestamp')));
  if (!parts.has('Message') || Number.isNaN(time.getTime())) return null;
  const clock = [time.getHours(), time.getMinutes(), time.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  const text = `[${clock}] [${attr('thread')}/${attr('level')}]: ${parts.get('Message')}`;
  const throwable = parts.get('Throwable');
  return (throwable ? `${text}\n${throwable}` : text).split(/\r?\n/);
}

/** Feed it one output line at a time, and call end() when the stream closes. */
export function createLog4jXmlReader(emit: (line: string) => void) {
  let pending: string[] = []; // lines of the event being read
  let size = 0;
  let inCdata = false;
  let afterEvent = false;

  const flushRaw = () => {
    const lines = pending;
    pending = [];
    size = 0;
    inCdata = false;
    lines.forEach(emit);
  };

  // Index just past the event's end tag, or -1. Tags inside CDATA are message text (chat can contain anything).
  const findEnd = (text: string) => {
    for (let i = 0; ; ) {
      if (inCdata) {
        const close = text.indexOf(CDATA_END, i);
        if (close < 0) return -1;
        inCdata = false;
        i = close + CDATA_END.length;
      }
      const open = text.indexOf(CDATA_START, i);
      const end = text.indexOf(EVENT_END, i);
      if (end >= 0 && (open < 0 || end < open)) return end + EVENT_END.length;
      if (open < 0) return -1;
      inCdata = true;
      i = open + CDATA_START.length;
    }
  };

  const line = (text: string): void => {
    if (!pending.length && !EVENT_START.test(text)) {
      if (!(afterEvent && !text.trim())) emit(text);
      afterEvent = false;
      return;
    }
    const end = findEnd(text);
    if (end < 0) {
      pending.push(text);
      size += text.length;
      if (size > MAX_EVENT_CHARS) flushRaw();
      return;
    }
    pending.push(text.slice(0, end));
    const formatted = formatEvent(pending.join('\n'));
    if (formatted) {
      pending = [];
      size = 0;
      formatted.forEach(emit);
    } else flushRaw();
    afterEvent = true;
    const rest = text.slice(end);
    if (rest.trim()) line(rest);
  };

  return { line, end: flushRaw };
}
