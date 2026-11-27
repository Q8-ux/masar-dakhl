import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const emptyState = () => ({
  version: 1,
  encryptedYoutubeTokens: null,
  projects: [],
  audits: [],
});

export function deriveKey(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest();
}

export function encryptJson(value, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map((part) => part.toString('base64url')).join('.');
}

export function decryptJson(payload, secret) {
  const [ivText, tagText, ciphertextText] = String(payload || '').split('.');
  if (!ivText || !tagText || !ciphertextText) throw new Error('بيانات التشفير غير صالحة');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    deriveKey(secret),
    Buffer.from(ivText, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(plaintext);
}

export class JsonStore {
  constructor(dataDir, encryptionKey) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'store.json');
    this.encryptionKey = encryptionKey;
    this.state = emptyState();
    this.writeChain = Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      this.state = { ...emptyState(), ...JSON.parse(raw) };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await this.persist();
    }
  }

  async persist() {
    this.writeChain = this.writeChain.then(async () => {
      const temp = `${this.file}.${process.pid}.tmp`;
      await fs.writeFile(temp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
      await fs.rename(temp, this.file);
    });
    return this.writeChain;
  }

  getYoutubeTokens() {
    if (!this.state.encryptedYoutubeTokens) return null;
    return decryptJson(this.state.encryptedYoutubeTokens, this.encryptionKey);
  }

  async setYoutubeTokens(tokens) {
    this.state.encryptedYoutubeTokens = encryptJson(tokens, this.encryptionKey);
    await this.audit('youtube.connected', { scopes: tokens.scope || null });
    await this.persist();
  }

  async clearYoutubeTokens() {
    this.state.encryptedYoutubeTokens = null;
    await this.audit('youtube.disconnected');
    await this.persist();
  }

  listProjects() {
    return [...this.state.projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createProject(input) {
    const now = new Date().toISOString();
    const project = {
      id: crypto.randomUUID(),
      title: String(input.title || 'مشروع جديد').slice(0, 150),
      niche: String(input.niche || '').slice(0, 120),
      status: 'idea',
      stage: 1,
      risk: 'unreviewed',
      notes: String(input.notes || '').slice(0, 3000),
      createdAt: now,
      updatedAt: now,
    };
    this.state.projects.unshift(project);
    await this.audit('project.created', { projectId: project.id });
    await this.persist();
    return project;
  }

  async updateProject(id, patch) {
    const project = this.state.projects.find((item) => item.id === id);
    if (!project) return null;
    const allowed = ['title', 'niche', 'status', 'stage', 'risk', 'notes', 'script', 'description', 'thumbnailPrompt'];
    for (const key of allowed) {
      if (patch[key] !== undefined) project[key] = typeof patch[key] === 'string' ? patch[key].slice(0, 30000) : patch[key];
    }
    project.stage = Math.max(1, Math.min(8, Number(project.stage || 1)));
    project.updatedAt = new Date().toISOString();
    await this.audit('project.updated', { projectId: id, fields: Object.keys(patch).filter((key) => allowed.includes(key)) });
    await this.persist();
    return project;
  }

  async audit(action, metadata = {}) {
    this.state.audits.unshift({ id: crypto.randomUUID(), action, metadata, at: new Date().toISOString() });
    this.state.audits = this.state.audits.slice(0, 300);
  }

  listAudits(limit = 50) {
    return this.state.audits.slice(0, Math.max(1, Math.min(100, Number(limit) || 50)));
  }
}
