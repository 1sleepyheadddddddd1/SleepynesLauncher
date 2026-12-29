import { useEffect, useRef } from 'react';

function lineClass(line: string) {
  if (line.startsWith('[launcher]') || line.startsWith('[mods]')) return 'log-launcher';
  if (/\b(ERROR|FATAL|Exception)\b/.test(line)) return 'log-error';
  if (/\bWARN\b/.test(line)) return 'log-warn';
  return '';
}

export default function ConsolePage({ logs, onClear }: { logs: string[]; onClear: () => void }) {
  const log = useRef<HTMLPreElement>(null);
  // Follow the newest line.
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [logs]);

  return (
    <div className="console-page">
      <div className="console-head">
        <h1>Console</h1>
        <button className="btn" onClick={() => void navigator.clipboard.writeText(logs.join('\n'))}>
          Copy
        </button>
        <button className="btn" onClick={onClear}>
          Clear
        </button>
      </div>
      <pre className="console" ref={log}>
        {logs.length === 0 && 'Game output appears here once you launch.'}
        {logs.map((line, i) => (
          <div key={i} className={lineClass(line)}>
            {line}
          </div>
        ))}
      </pre>
    </div>
  );
}
