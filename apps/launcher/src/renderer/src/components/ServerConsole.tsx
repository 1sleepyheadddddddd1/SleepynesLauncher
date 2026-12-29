import { useEffect, useRef, useState } from 'react';

interface Props {
  logs: string[];
  running: boolean;
  placeholder: string;
  hint: string;
  onSend: (command: string) => void;
}

/** A hosted server's log with a command line under it, for both editions. */
export default function ServerConsole({ logs, running, placeholder, hint, onSend }: Props) {
  const [command, setCommand] = useState('');
  const log = useRef<HTMLPreElement>(null);

  // Follow the newest line. Only the log moves, not the page around it.
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [logs]);

  return (
    <section>
      <h2>Server console</h2>
      <pre className="console server-console" ref={log}>
        {logs.map((line, i) => (
          <div key={i}>{line}</div>
        ))}
      </pre>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          onSend(command);
          setCommand('');
        }}
      >
        <input className="field-input mono" aria-label="Server command" placeholder={placeholder} value={command} disabled={!running} maxLength={256} onChange={(e) => setCommand(e.target.value)} />
        <button className="btn" type="submit" disabled={!running || !command.trim()}>
          Send
        </button>
      </form>
      <p className="muted">{hint}</p>
    </section>
  );
}
