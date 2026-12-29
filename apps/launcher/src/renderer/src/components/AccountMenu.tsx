import { useEffect, useRef, useState } from 'react';
import type { AccountList, DeviceCodeInfo } from '@sleepynes/shared';
import { api, cleanError } from '../api';
import Avatar from './Avatar';
import Dialog from './Dialog';
import Icon from './Icon';
import Notice from './Notice';

interface AccountMenuProps {
  accounts: AccountList;
  setAccounts: (a: AccountList) => void;
  msConfigured: boolean;
}

export default function AccountMenu({ accounts, setAccounts, msConfigured }: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const current = accounts.accounts.find((a) => a.id === accounts.selected);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      chip.current?.focus();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="account-menu" ref={ref}>
      <button
        ref={chip}
        className="account-chip"
        title={current?.name}
        aria-label={current ? `Account: ${current.name}` : 'Sign in'}
        aria-expanded={accounts.accounts.length ? open : undefined}
        onClick={() => (accounts.accounts.length ? setOpen(!open) : setAdding(true))}
      >
        {/* Offline accounts have no skin of their own, so only their name is shown. */}
        {current?.type === 'msa' && <Avatar account={current} size={28} />}
        <span className="cut">{current ? current.name : 'Sign in'}</span>
      </button>

      {open && (
        <div className="dropdown panel-face">
          {accounts.accounts.map((a) => (
            <div key={a.id} className={`dropdown-row ${a.id === accounts.selected ? 'selected' : ''}`}>
              <button className="dropdown-pick" aria-current={a.id === accounts.selected ? 'true' : undefined} onClick={async () => setAccounts(await api.selectAccount(a.id))}>
                <Avatar account={a} size={30} />
                <span>
                  <b className="cut">{a.name}</b>
                  <small className="muted">{a.type === 'msa' ? 'Microsoft' : 'Offline'}</small>
                </span>
              </button>
              <button className="icon-btn danger" title="Remove account" aria-label={`Remove account ${a.name}`} onClick={async () => setAccounts(await api.removeAccount(a.id))}>
                <Icon name="close" />
              </button>
            </div>
          ))}
          <button
            className="btn wide"
            onClick={() => {
              setOpen(false);
              chip.current?.focus(); // this menu goes away, so the dialog must hand the focus back to the button
              setAdding(true);
            }}
          >
            Add account
          </button>
        </div>
      )}

      {adding && <AddAccountModal accounts={accounts} setAccounts={setAccounts} msConfigured={msConfigured} onClose={() => setAdding(false)} />}
    </div>
  );
}

export function AddAccountModal({ accounts, setAccounts, msConfigured, onClose }: { accounts: AccountList; setAccounts: (a: AccountList) => void; msConfigured: boolean; onClose: () => void }) {
  const [offlineName, setOfflineName] = useState('');
  const [code, setCode] = useState<DeviceCodeInfo | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => api.onAuthCode(setCode), []);

  async function run(action: () => Promise<AccountList>) {
    setError(null);
    try {
      setAccounts(await action());
      onClose();
    } catch (e) {
      setError(cleanError(e));
    }
  }

  async function microsoft() {
    setLoggingIn(true);
    setCode(null);
    await run(api.loginMicrosoft);
    setLoggingIn(false);
    setCode(null);
  }

  function close() {
    if (loggingIn) void api.cancelLogin();
    onClose();
  }

  // Mirrors requireOwner() in the main process, which is what actually enforces it.
  const locked = msConfigured && !accounts.accounts.some((a) => a.type === 'msa');
  const offlineSection = locked ? (
    <section className="dialog-section">
      <h3>Offline</h3>
      <p>Sign in with the Microsoft account that owns Minecraft first. Then you can add offline accounts here.</p>
    </section>
  ) : (
    <section className="dialog-section">
      <h3>Offline</h3>
      <p>Singleplayer and offline-mode servers (like the ones you host from Multiplayer).</p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api.addOffline(offlineName));
        }}
      >
        <input className="field-input" placeholder="Username" aria-label="Username" value={offlineName} maxLength={16} onChange={(e) => setOfflineName(e.target.value)} />
        <button className="btn" type="submit" disabled={!offlineName}>
          Add
        </button>
      </form>
    </section>
  );

  return (
    <Dialog label="Add account" title="Add account" width={460} onClose={close}>
      {/* Without Microsoft sign-in in this build, the working option comes first. */}
      {!msConfigured && offlineSection}

      <section className="dialog-section">
        <h3>Microsoft</h3>
        {!msConfigured ? (
          <p>Microsoft sign-in isn't available in this version yet. An offline account works for singleplayer, LAN and offline-mode servers.</p>
        ) : code ? (
          <div className="device-code">
            <p>
              Go to{' '}
              <a href={code.verificationUri} target="_blank" rel="noreferrer">
                {code.verificationUri}
              </a>{' '}
              and enter
            </p>
            <button className="code" title="Click to copy" onClick={() => navigator.clipboard.writeText(code.userCode)}>
              {code.userCode}
            </button>
            <p>Waiting for you to finish signing in…</p>
          </div>
        ) : (
          <button className="btn primary wide" disabled={loggingIn} onClick={microsoft}>
            {loggingIn ? 'Contacting Microsoft…' : 'Sign in with Microsoft'}
          </button>
        )}
      </section>

      {msConfigured && offlineSection}

      {error && (
        <Notice kind="error" role="alert">
          {error}
        </Notice>
      )}
    </Dialog>
  );
}
