import path from 'node:path';

const bool = (value, fallback = false) => {
  if (value == null || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(value);
};

export function loadConfig(env = process.env) {
  const argValue = (name) => {
    const index = process.argv.indexOf(name);
    return index >= 0 ? process.argv[index + 1] : undefined;
  };
  const port = Number(env.PORT || argValue('--port') || 3000);
  const host = env.HOST || argValue('--host') || '0.0.0.0';
  const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, '');
  const config = {
    env: env.NODE_ENV || 'development',
    port,
    host,
    publicUrl,
    dataDir: path.resolve(env.DATA_DIR || './data'),
    adminPassword: env.ADMIN_PASSWORD || '',
    sessionSecret: env.SESSION_SECRET || '',
    encryptionKey: env.APP_ENCRYPTION_KEY || '',
    google: {
      clientId: env.GOOGLE_CLIENT_ID || '',
      clientSecret: env.GOOGLE_CLIENT_SECRET || '',
      redirectUri: env.GOOGLE_REDIRECT_URI || `${publicUrl}/api/oauth/callback`,
    },
    ai: {
      baseUrl: (env.AI_BASE_URL || '').replace(/\/$/, ''),
      apiKey: env.AI_API_KEY || '',
      model: env.AI_MODEL || '',
    },
    elevenlabs: {
      apiKey: env.ELEVENLABS_API_KEY || '',
      voiceId: env.ELEVENLABS_VOICE_ID || '',
    },
    demoMode: bool(env.DEMO_MODE, (env.NODE_ENV || 'development') !== 'production'),
  };

  const missingSecurity = [
    ['ADMIN_PASSWORD', config.adminPassword],
    ['SESSION_SECRET', config.sessionSecret],
    ['APP_ENCRYPTION_KEY', config.encryptionKey],
  ].filter(([, value]) => value.length < 20).map(([name]) => name);

  if (config.env === 'production' && missingSecurity.length) {
    throw new Error(`متغيرات الحماية ناقصة أو قصيرة: ${missingSecurity.join(', ')}`);
  }

  return config;
}

export function publicConfig(config) {
  return {
    appName: 'مسار الدخل',
    environment: config.env,
    demoMode: config.demoMode,
    youtubeConfigured: Boolean(config.google.clientId && config.google.clientSecret),
    aiConfigured: Boolean(config.ai.baseUrl && config.ai.apiKey && config.ai.model),
    voiceConfigured: Boolean(config.elevenlabs.apiKey && config.elevenlabs.voiceId),
  };
}
