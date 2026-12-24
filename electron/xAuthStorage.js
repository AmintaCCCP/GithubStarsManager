/**
 * Encrypted storage for X auth cookies in Electron via safeStorage.
 *
 * Implements encrypted persistence under `<userData>/x-auth.enc`.
 * Injected with { fs, pathModule, userDataPath, safeStorage } for easy unit testing.
 */

const X_AUTH_FILENAME = 'x-auth.enc';
const PROFILE_ID_PATTERN = /^p_[a-z0-9_-]{1,32}$/;

function isValidProfileId(profileId) {
  return typeof profileId === 'string' && PROFILE_ID_PATTERN.test(profileId);
}

function getXAuthPath(userDataPath, pathModule, profileId) {
  if (!profileId || profileId === 'default') {
    return pathModule.join(userDataPath, X_AUTH_FILENAME);
  }
  if (!isValidProfileId(profileId)) {
    throw new Error(`Invalid profile ID for X auth storage: ${String(profileId)}`);
  }
  return pathModule.join(userDataPath, 'profiles', profileId, X_AUTH_FILENAME);
}

const X_COOKIE_VALUE_PATTERN = /^[\w%+/=.~-]+$/;
const MAX_COOKIE_LENGTH = 512;

function saveEncryptedXAuth({ fs, pathModule, userDataPath, safeStorage }, auth, profileId) {
  let filePath;
  try {
    filePath = getXAuthPath(userDataPath, pathModule, profileId);
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (!auth || typeof auth.authToken !== 'string' || typeof auth.ct0 !== 'string') {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      /* ignore */
    }
    return { success: true };
  }
  const authToken = auth.authToken
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();
  const ct0 = auth.ct0
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();
  if (!authToken && !ct0) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      /* ignore */
    }
    return { success: true };
  }
  if (
    authToken.length > MAX_COOKIE_LENGTH ||
    ct0.length > MAX_COOKIE_LENGTH ||
    !X_COOKIE_VALUE_PATTERN.test(authToken) ||
    !X_COOKIE_VALUE_PATTERN.test(ct0)
  ) {
    return { success: false, error: 'invalid auth cookies' };
  }
  const payload = JSON.stringify({ authToken, ct0 });

  if (
    !safeStorage ||
    typeof safeStorage.isEncryptionAvailable !== 'function' ||
    !safeStorage.isEncryptionAvailable()
  ) {
    return {
      success: false,
      error: 'SafeStorage encryption is unavailable on this system; credentials not saved to disk.',
    };
  }

  try {
    const dir = pathModule.dirname(filePath);
    if (dir && !fs.existsSync(dir) && typeof fs.mkdirSync === 'function') {
      fs.mkdirSync(dir, { recursive: true });
    }
    const encrypted = safeStorage.encryptString(payload);
    fs.writeFileSync(filePath, encrypted);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function loadEncryptedXAuth({ fs, pathModule, userDataPath, safeStorage }, profileId) {
  try {
    const filePath = getXAuthPath(userDataPath, pathModule, profileId);
    if (!fs.existsSync(filePath)) return null;
    if (
      !safeStorage ||
      typeof safeStorage.isEncryptionAvailable !== 'function' ||
      !safeStorage.isEncryptionAvailable()
    ) {
      return null;
    }
    const buf = fs.readFileSync(filePath);
    if (!buf || buf.length === 0) return null;

    const payloadStr = safeStorage.decryptString(buf);
    const data = JSON.parse(payloadStr);
    if (
      data &&
      typeof data.authToken === 'string' &&
      typeof data.ct0 === 'string' &&
      data.authToken &&
      data.ct0
    ) {
      return { authToken: data.authToken, ct0: data.ct0 };
    }
    return null;
  } catch {
    return null;
  }
}

function clearEncryptedXAuth({ fs, pathModule, userDataPath }, profileId) {
  try {
    const filePath = getXAuthPath(userDataPath, pathModule, profileId);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

module.exports = {
  X_AUTH_FILENAME,
  getXAuthPath,
  saveEncryptedXAuth,
  loadEncryptedXAuth,
  clearEncryptedXAuth,
};
