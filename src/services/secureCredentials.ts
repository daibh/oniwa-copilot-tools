import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const PAT_ENV_VAR = 'EXT_SKILLS_SYNC_PAT';
const OAUTH_CLIENT_ID_ENV_VAR = 'EXT_SKILLS_SYNC_OAUTH_CLIENT_ID';

export class SecureCredentialsService {
  async readPat(): Promise<string | undefined> {
    return this.readSecret(PAT_ENV_VAR);
  }

  async storePat(value: string): Promise<void> {
    await this.storeSecret(PAT_ENV_VAR, value);
  }

  async readOauthClientId(): Promise<string | undefined> {
    return this.readSecret(OAUTH_CLIENT_ID_ENV_VAR);
  }

  async storeOauthClientId(value: string): Promise<void> {
    await this.storeSecret(OAUTH_CLIENT_ID_ENV_VAR, value);
  }

  private async readSecret(envVar: string): Promise<string | undefined> {
    if (process.platform !== 'win32') {
      return process.env[envVar]?.trim() || undefined;
    }

    const encrypted = await this.getWindowsUserEnvVar(envVar);
    if (!encrypted) {
      return undefined;
    }

    return this.decryptWithDpapi(encrypted);
  }

  private async storeSecret(envVar: string, value: string): Promise<void> {
    const normalized = value.trim();
    if (!normalized) {
      throw new Error('Value cannot be empty.');
    }

    if (process.platform !== 'win32') {
      throw new Error(
        `Secure credential storage is only supported on Windows. Set ${envVar} manually on this platform.`
      );
    }

    const encrypted = await this.encryptWithDpapi(normalized);
    await this.setWindowsUserEnvVar(envVar, encrypted);
  }

  private async encryptWithDpapi(plainText: string): Promise<string> {
    const inputBase64 = Buffer.from(plainText, 'utf8').toString('base64');

    const { stdout } = await execFileAsync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Add-Type -AssemblyName System.Security; ` +
          `$bytes = [Convert]::FromBase64String('${inputBase64}'); ` +
          `$protected = [System.Security.Cryptography.ProtectedData]::Protect(` +
          `$bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
          `[Convert]::ToBase64String($protected)`,
      ],
      { windowsHide: true }
    );

    const result = stdout.trim();
    if (!result) {
      throw new Error('DPAPI encryption failed.');
    }

    return result;
  }

  private async decryptWithDpapi(encryptedBase64: string): Promise<string | undefined> {
    try {
      const { stdout } = await execFileAsync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Add-Type -AssemblyName System.Security; ` +
            `$protected = [Convert]::FromBase64String('${encryptedBase64}'); ` +
            `$bytes = [System.Security.Cryptography.ProtectedData]::Unprotect(` +
            `$protected, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
            `[System.Text.Encoding]::UTF8.GetString($bytes)`,
        ],
        { windowsHide: true }
      );

      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  }

  private async getWindowsUserEnvVar(name: string): Promise<string | undefined> {
    try {
      const { stdout } = await execFileAsync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `[Environment]::GetEnvironmentVariable('${name.replace(/'/g, "''")}', 'User')`,
        ],
        { windowsHide: true }
      );
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  }

  private async setWindowsUserEnvVar(name: string, value: string): Promise<void> {
    await execFileAsync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `[Environment]::SetEnvironmentVariable(` +
          `'${name.replace(/'/g, "''")}', '${value.replace(/'/g, "''")}', 'User')`,
      ],
      { windowsHide: true }
    );
  }
}
