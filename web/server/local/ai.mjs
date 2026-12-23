import { cloudflareWorkersAiEndpoint, cloudflareWorkersAiModel, createPlanningAiHandler, createStructuredModelClient } from '../planningAiGateway.mjs';
import { normalizeGroupSearchCandidates } from '../groupSearchModel.mjs';
import { getGroupSubtopic } from '../../src/together/groupTaxonomy.ts';
import { check } from './groups.mjs';

const roomPattern = /^(group|activity):([A-Za-z0-9_-]{1,180})$/u;
const cleanText = (value, max, required = true) => {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) return null;
  const text = value.trim();
  return text || (required ? null : '');
};

export function createAccountAi(db, auth, groups, { origin, readPlaces, cloud = false, ...config }) {
  const provider = config.provider ?? process.env.MOIMIN_AI_PROVIDER ?? 'openai-compatible';
  const gemini = provider === 'gemini';
  const cloudflare = provider === 'cloudflare-workers-ai';
  const allowGeminiDevelopment = config.allowGeminiDevelopment ?? process.env.MOIMIN_AI_GEMINI_DEVELOPMENT_ENABLED === '1';
  // Gemini's development configuration is deliberately unavailable in cloud and private rooms.
  if (gemini && (cloud || !allowGeminiDevelopment || !origin || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname))) return null;
  const model = (config.model ?? process.env.MOIMIN_AI_MODEL ?? (cloudflare ? cloudflareWorkersAiModel : undefined))?.trim();
  const apiKey = config.apiKey ?? process.env.MOIMIN_AI_MODEL_KEY ?? (gemini ? process.env.GEMINI_API_KEY : undefined);
  if ((gemini || cloudflare) && (!model || typeof apiKey !== 'string' || !apiKey.trim())) return null;
  const accountId = config.cloudflareAccountId ?? process.env.MOIMIN_AI_CLOUDFLARE_ACCOUNT_ID;
  const modelUrl = cloudflare && accountId
    ? cloudflareWorkersAiEndpoint(accountId, model)
    : config.modelUrl ?? process.env.MOIMIN_AI_MODEL_URL ??
      (gemini ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' : '');
  if (!modelUrl) return null;
  const chatEnabled = !gemini && (config.enableChat ?? process.env.MOIMIN_CHAT_AI_ENABLED === '1');
  const roomEnabled = !gemini && (config.enableRoom ?? process.env.MOIMIN_ROOM_AI_ENABLED === '1');
  const structuredGenerate = createStructuredModelClient({
    provider, modelUrl, model: model || 'spotlog-local', apiKey, allowGeminiDevelopment, fetchImpl: config.fetchImpl,
  });
  const catalog = config.catalog ?? readPlaces();
  const activity = db.prepare('SELECT payload FROM appointments WHERE gid=? AND id=?');
  const club = db.prepare('SELECT profile FROM clubs WHERE id=?');
  const saved = db.prepare('SELECT author,payload FROM entries WHERE gid=? AND aid=? AND id=? AND kind=?');
  const publicClub = db.prepare(`SELECT c.profile FROM clubs c WHERE c.id=? AND c.published=1
    AND NOT EXISTS(SELECT 1 FROM people p WHERE p.gid=c.id AND p.uid=? AND p.status='BLOCKED')`);

  function verify(input, request) {
    const uid = auth.actor(request)?.id;
    const { userId, groupId, roomId } = input.scope;
    check(uid && uid === userId, 401, 'ACCOUNT_CHANGED');
    const room = roomPattern.exec(roomId);
    check(room && groups.member(groupId, uid), 403, 'ROOM_ACCESS_DENIED');
    const aid = room[1] === 'activity' ? room[2] : '';
    const appointment = aid && activity.get(groupId, aid);
    check(aid ? appointment : room[2] === groupId, 403, 'ROOM_ACCESS_DENIED');

    if (input.feature === 'REVIEW_DRAFT') {
      const record = appointment ? JSON.parse(appointment.payload) : JSON.parse(club.get(groupId).profile);
      check(input.facts.scope.name === (appointment ? record.title : record.name).trim(), 409, 'SOURCE_CHANGED');
      if (appointment) {
        const expected = input.facts.activities[0];
        check(expected && expected.title === record.title.trim() && expected.date === record.date
          && expected.endDate === (record.endDate || '') && expected.status === record.status, 409, 'SOURCE_CHANGED');
      }
      for (const review of input.facts.ownReviews) {
        const savedPost = saved.get(groupId, aid, review.id, 'posts');
        check(savedPost?.author === uid, 409, 'SOURCE_CHANGED');
        const post = JSON.parse(savedPost.payload);
        check(!post.deleted && post.category === 'REVIEW' && post.title.slice(0, 120).trim() === review.title
          && post.body.slice(0, 1600).trim() === review.body, 409, 'SOURCE_CHANGED');
      }
      return;
    }

    for (const source of input.sources) {
      const entry = saved.get(groupId, aid, source.id, 'messages');
      check(entry?.author && entry.author === source.authorId, 409, 'SOURCE_CHANGED');
      const message = JSON.parse(entry.payload);
      check(!message.deleted && message.entity === undefined && message.placeProposal === undefined && message.sharedLocation === undefined && message.attachment === undefined
        && message.roomId === roomId && message.body === source.body && message.createdAt === source.createdAt, 409, 'SOURCE_CHANGED');
    }
  }

  function publicCandidates(candidates, request) {
    const uid = auth.actor(request)?.id;
    check(uid, 401, 'ACCOUNT_CHANGED');
    return candidates.flatMap(({ id }) => {
      const row = publicClub.get(id, uid);
      if (!row) return [];
      const profile = JSON.parse(row.profile);
      const discovery = profile.discovery || {};
      if (discovery.recruitment !== 'OPEN') return [];
      const limit = (value, size) => typeof value === 'string' ? value.slice(0, size) : '';
      const introduction = [discovery.welcome, profile.introduction].filter(value => typeof value === 'string' && value.trim()).join(' ').replace(/\s+/gu, ' ');
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const nextActivity = (Array.isArray(profile.publicActivities) ? profile.publicActivities : [])
        .filter(item => item.status === 'PLANNED' && typeof item.date === 'string' && item.date >= today && typeof item.title === 'string' && item.title.trim())
        .sort((first, second) => first.date.localeCompare(second.date) || (first.startTime || '').localeCompare(second.startTime || ''))[0];
      return normalizeGroupSearchCandidates([{
        id, name: limit(profile.name, 100), region: limit(profile.region, 64),
        district: limit(discovery.district, 55), neighborhood: limit(discovery.neighborhood, 55),
        introduction: limit(introduction, 110),
        topics: Array.isArray(discovery.topics) ? discovery.topics.slice(0, 8) : [],
        subtopics: Array.isArray(discovery.subtopics) ? discovery.subtopics.flatMap(id => getGroupSubtopic(id)?.label || []).slice(0, 5) : [],
        ...(nextActivity && { nextActivity: { title: limit(nextActivity.title, 95), date: nextActivity.date, ...(nextActivity.startTime && { startTime: nextActivity.startTime }) } }),
      }], cleanText) || [];
    });
  }

  const handle = createPlanningAiHandler({
    catalog, modelUrl, allowedOrigin: origin, provider, allowGeminiDevelopment, structuredGenerate,
    fetchImpl: config.fetchImpl, timeoutMs: config.timeoutMs,
    maxConcurrent: 2, enableLocalChatSummary: chatEnabled,
    verifyScopedInput: verify, prepareGroupCandidates: publicCandidates,
    onDiagnostic: cloud ? diagnostic => console.warn('[planning-ai]', JSON.stringify(diagnostic)) : undefined,
  });
  return { handle, provider, chatEnabled, roomGenerate: roomEnabled ? structuredGenerate : undefined, timeoutMs: config.timeoutMs };
}
