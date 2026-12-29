import { MS_CLIENT_ID } from '../config';
import { fetchJson, HttpError } from '../net/http';

const MS_OAUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
// Least privilege: Xbox Live sign-in (needed for Minecraft) + offline_access for refresh tokens. Nothing else.
const SCOPE = 'XboxLive.signin offline_access';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const form = (body: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(body).toString(),
});
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify(body),
});

function clientId(): string {
  if (!MS_CLIENT_ID) throw new Error('Microsoft login is not configured yet: set MS_CLIENT_ID (see README)');
  return MS_CLIENT_ID;
}

const XSTS_ERRORS: Record<string, string> = {
  '2148916233': 'This Microsoft account has no Xbox profile. Sign in once at xbox.com, then try again.',
  '2148916235': 'Xbox Live is not available in your country.',
  '2148916236': 'This account needs adult verification on xbox.com.',
  '2148916237': 'This account needs adult verification on xbox.com.',
  '2148916238': 'This is a child account; an adult must add it to a Microsoft Family first.',
};

export interface MinecraftLogin {
  uuid: string;
  name: string;
  accessToken: string;
  expiresAt: number;
  refreshToken: string;
  xuid: string;
}

interface MsToken {
  access_token: string;
  refresh_token: string;
}

// Microsoft token -> Xbox Live -> XSTS -> Minecraft token -> profile.
async function minecraftLogin(ms: MsToken): Promise<MinecraftLogin> {
  const xbl = await fetchJson<{ Token: string; DisplayClaims: { xui: { uhs: string }[] } }>(
    'https://user.auth.xboxlive.com/user/authenticate',
    json({
      Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${ms.access_token}` },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
    }),
  );
  const userHash = xbl.DisplayClaims.xui[0]?.uhs;
  if (!userHash) throw new Error('Xbox Live returned no user hash');

  const xsts = await fetchJson<{ Token: string; DisplayClaims?: { xui?: { xid?: string }[] } }>(
    'https://xsts.auth.xboxlive.com/xsts/authorize',
    json({ Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.Token] }, RelyingParty: 'rp://api.minecraftservices.com/', TokenType: 'JWT' }),
  ).catch((err: unknown) => {
    let code: string | undefined;
    try {
      code = String(JSON.parse((err as HttpError).body).XErr);
    } catch {
      code = undefined;
    }
    throw new Error((code && XSTS_ERRORS[code]) ?? 'Xbox Live authorization failed');
  });

  const mc = await fetchJson<{ access_token: string; expires_in: number }>(
    'https://api.minecraftservices.com/authentication/login_with_xbox',
    json({ identityToken: `XBL3.0 x=${userHash};${xsts.Token}` }),
  ).catch((err: unknown) => {
    if ((err as HttpError).status === 403) throw new Error('This Azure app is not approved for the Minecraft API yet (see README)');
    throw err;
  });

  const profile = await fetchJson<{ id: string; name: string }>('https://api.minecraftservices.com/minecraft/profile', {
    headers: { Authorization: `Bearer ${mc.access_token}` },
  }).catch((err: unknown) => {
    if ((err as HttpError).status === 404) throw new Error("This Microsoft account doesn't own Minecraft: Java Edition");
    throw err;
  });
  if (!/^[0-9a-f]{32}$/.test(profile.id) || !/^[A-Za-z0-9_]{1,16}$/.test(profile.name)) throw new Error('Minecraft returned an invalid profile');

  return {
    uuid: profile.id,
    name: profile.name,
    accessToken: mc.access_token,
    expiresAt: Date.now() + mc.expires_in * 1000,
    refreshToken: ms.refresh_token,
    xuid: xsts.DisplayClaims?.xui?.[0]?.xid ?? '0',
  };
}

export interface DeviceCodeInfo {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
}

// Device code flow: the launcher never sees a password. The user signs in on microsoft.com in their own browser.
export function startDeviceLogin({ onCode }: { onCode: (info: DeviceCodeInfo) => void }) {
  let cancelled = false;
  const promise = (async () => {
    const code = await fetchJson<{ user_code: string; device_code: string; verification_uri: string; expires_in: number; interval?: number }>(
      `${MS_OAUTH}/devicecode`,
      form({ client_id: clientId(), scope: SCOPE }),
    );
    onCode({ userCode: code.user_code, verificationUri: code.verification_uri, expiresIn: code.expires_in });

    let interval = (code.interval ?? 5) * 1000;
    const deadline = Date.now() + code.expires_in * 1000;
    while (Date.now() < deadline) {
      await sleep(interval);
      if (cancelled) throw new Error('Login cancelled');
      const res = await fetch(`${MS_OAUTH}/token`, {
        ...form({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: clientId(), device_code: code.device_code }),
        signal: AbortSignal.timeout(20_000),
      });
      const body = (await res.json()) as MsToken & { error?: string; error_description?: string };
      if (res.ok) return minecraftLogin(body);
      if (body.error === 'authorization_pending') continue;
      if (body.error === 'slow_down') {
        interval += 5000;
        continue;
      }
      throw new Error(body.error === 'authorization_declined' ? 'Sign-in was declined' : 'Microsoft sign-in failed');
    }
    throw new Error('The login code expired, please try again');
  })();
  return {
    promise,
    cancel: () => {
      cancelled = true;
    },
  };
}

export async function refreshLogin(refreshToken: string): Promise<MinecraftLogin> {
  const ms = await fetchJson<MsToken>(`${MS_OAUTH}/token`, form({ grant_type: 'refresh_token', client_id: clientId(), refresh_token: refreshToken, scope: SCOPE })).catch(
    (err: unknown) => {
      if ((err as HttpError).status === 400) throw new Error('Your Microsoft session expired, please sign in again');
      throw err;
    },
  );
  return minecraftLogin(ms);
}
