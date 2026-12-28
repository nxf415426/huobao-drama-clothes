/**
 * 分镜拆解 Agent 工具
 * 模块级单例 — episodeId + dramaId 通过 RequestContext 按请求注入
 */
import { createTool } from '@mastra/core/tools'
import type { ToolExecutionContext } from '@mastra/core/tools'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { db, getInsertId, schema } from '../../db/index.js'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { now } from '../../utils/response.js'
import { logTaskProgress, logTaskSuccess } from '../../utils/task-logger.js'
import { getDramaId, getEpisodeId } from '../context.js'
import { resolveVoiceMentions } from '../../services/character-voice-references.js'
import { getScriptScenes, scriptSceneSections } from '../../utils/script-scenes.js'

function validateVideoPromptVoices(prompt: string | undefined, dramaId: number, characterIds: number[] = []) {
  if (!prompt?.includes('#')) return
  const characters = db.select({ id: schema.characters.id, name: schema.characters.name, voiceAudioUrl: schema.characters.voiceAudioUrl }).from(schema.characters)
    .where(and(eq(schema.characters.dramaId, dramaId), isNull(schema.characters.deletedAt))).all()
  // Validate the model's references, but persist the original editable #tokens.
  resolveVoiceMentions(prompt, characters.map(c => ({ ...c, bound: characterIds.includes(c.id) })))
}

function syncStoryboardCharacters(storyboardId: number, characterIds: number[]) {
  db.delete(schema.storyboardCharacters)
    .where(eq(schema.storyboardCharacters.storyboardId, storyboardId)).run()


  const uniqueIds = [...new Set(characterIds.filter(Boolean))]
  if (!uniqueIds.length) return

  for (const characterId of uniqueIds) {
    db.insert(schema.storyboardCharacters).values({
      storyboardId,
      characterId,
    }).run()
  }
}

function syncStoryboardProps(storyboardId: number, propIds: number[]) {
  db.delete(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, storyboardId)).run()

  const uniqueIds = [...new Set(propIds.filter(Boolean))]
  if (!uniqueIds.length) return

  for (const propId of uniqueIds) {
    db.insert(schema.storyboardProps).values({
      storyboardId,
      propId,
    }).run()
  }
}

function getEpisodeSceneIds(episodeId: number) {
  const links = db.select().from(schema.episodeScenes)
    .where(eq(schema.episodeScenes.episodeId, episodeId)).all()
  return new Set(links.map(link => link.sceneId))
}

function getEpisodeCharacterIds(episodeId: number) {
  const links = db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.episodeId, episodeId)).all()
  return new Set(links.map(link => link.characterId))
}

function getEpisodePropIds(episodeId: number) {
  const links = db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.episodeId, episodeId)).all()
  return new Set(links.map(link => link.propId))
}

function validateStoryboardBindings(episodeId: number, dramaId: number, sceneId: number | null | undefined, characterIds: number[] | undefined, propIds?: number[] | undefined, linkAssets = true, validateLinked = false) {
  const episodeSceneIds = getEpisodeSceneIds(episodeId)
  const episodeCharacterIds = getEpisodeCharacterIds(episodeId)
  const episodePropIds = getEpisodePropIds(episodeId)

  // 场景/角色/道具属于本剧但尚未关联到当前集时，自动补关联（拆分时即完成绑定）
  if (sceneId != null && (validateLinked || !episodeSceneIds.has(sceneId))) {
    const scene = db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).get()
    if (!scene || scene.dramaId !== dramaId || scene.deletedAt) {
      throw new Error(`scene_id ${sceneId} 不属于当前项目`)
    }
    if (linkAssets && !episodeSceneIds.has(sceneId)) db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: now() }).run()
  }

  const uniqueCharacterIds = [...new Set((characterIds || []).filter(Boolean))]
  for (const characterId of uniqueCharacterIds) {
    if (!validateLinked && episodeCharacterIds.has(characterId)) continue
    const character = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).get()
    if (!character || character.dramaId !== dramaId || character.deletedAt) {
      throw new Error(`character_id ${characterId} 不属于当前项目`)
    }
    if (linkAssets && !episodeCharacterIds.has(characterId)) db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: now() }).run()
  }

  const uniquePropIds = [...new Set((propIds || []).filter(Boolean))]
  for (const propId of uniquePropIds) {
    if (!validateLinked && episodePropIds.has(propId)) continue
    const prop = db.select().from(schema.props).where(eq(schema.props.id, propId)).get()
    if (!prop || prop.dramaId !== dramaId || prop.deletedAt) {
      throw new Error(`prop_id ${propId} 不属于当前项目`)
    }
    if (linkAssets && !episodePropIds.has(propId)) db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: now() }).run()
  }
}

type ToolContext = ToolExecutionContext | undefined

function requireIds(context: ToolContext): { episodeId: number; dramaId: number } | { error: string } {
  const episodeId = getEpisodeId(context?.requestContext)
  const dramaId = getDramaId(context?.requestContext)
  if (!episodeId || !dramaId) return { error: 'Missing episodeId/dramaId in request context' }
  return { episodeId, dramaId }
}

const readStoryboardContext = createTool({
  id: 'read_storyboard_context',
  description: 'Read the screenplay, characters, scenes, and props for storyboard breakdown.',
  inputSchema: z.object({}),
  execute: async (_input, context) => {
    const ids = requireIds(context)
    if ('error' in ids) return ids
    const { episodeId, dramaId } = ids
    const [ep] = await db.select().from(schema.episodes)
      .where(eq(schema.episodes.id, episodeId))
    if (!ep) return { error: 'Episode not found' }
    const draft = context?.requestContext?.get('storyboardDraft' as never) as StoryboardDraft | undefined
    const fullScript = ep.scriptContent || ep.content
    const script = draft?.sceneKey ? scriptSceneSections(fullScript || '').find(scene => scene.key === draft.sceneKey)?.text : fullScript
    if (!script) return { error: 'Episode has no script' }

    const charLinks = await db.select().from(schema.episodeCharacters)
      .where(eq(schema.episodeCharacters.episodeId, episodeId))
    const sceneLinks = await db.select().from(schema.episodeScenes)
      .where(eq(schema.episodeScenes.episodeId, episodeId))
    const propLinks = await db.select().from(schema.episodeProps)
      .where(eq(schema.episodeProps.episodeId, episodeId))

    const linkedCharacterIds = new Set(charLinks.map(link => link.characterId))
    const linkedSceneIds = new Set(sceneLinks.map(link => link.sceneId))
    const linkedPropIds = new Set(propLinks.map(link => link.propId))

    const chars = await db.select().from(schema.characters)
      .where(eq(schema.characters.dramaId, dramaId))
    const scns = await db.select().from(schema.scenes)
      .where(eq(schema.scenes.dramaId, dramaId))
    const prps = await db.select().from(schema.props)
      .where(eq(schema.props.dramaId, dramaId))
    const existingStoryboards = await db.select().from(schema.storyboards)
      .where(eq(schema.storyboards.episodeId, episodeId))

    const characters = chars
      .filter(c => !c.deletedAt)
      .filter(c => !linkedCharacterIds.size || linkedCharacterIds.has(c.id))
      .map(c => ({
        id: c.id,
        name: c.name,
        role: c.role || '',
        description: c.description || '',
        appearance: c.appearance || '',
        styling: c.styling || '',
        image_url: c.imageUrl || '',
        reference_images: c.referenceImages || '',
        has_voice: Boolean(c.voiceAudioUrl?.trim()),
        voice_reference: c.voiceAudioUrl?.trim() ? `#${c.name}` : null,
      }))

    const scenes = scns
      .filter(s => !s.deletedAt)
      .filter(s => !linkedSceneIds.size || linkedSceneIds.has(s.id))
      .map(s => ({
        id: s.id,
        location: s.location,
        time: s.time,
        prompt: s.prompt || '',
        lighting: s.lighting || '',
        image_url: s.imageUrl || '',
        storyboard_count: s.storyboardCount || 0,
      }))

    const props = prps
      .filter(p => !p.deletedAt)
      .filter(p => !linkedPropIds.size || linkedPropIds.has(p.id))
      .map(p => ({
        id: p.id,
        name: p.name,
        type: p.type || '',
        description: p.description || '',
        image_url: p.imageUrl || '',
      }))

    const existingStoryboardPayload = await Promise.all(existingStoryboards
      .filter(sb => !sb.deletedAt && (!draft?.sceneKey || sb.scriptSceneKey === draft.sceneKey))
      .map(async (sb) => {
        const links = await db.select().from(schema.storyboardCharacters)
          .where(eq(schema.storyboardCharacters.storyboardId, sb.id))
        const sbPropLinks = await db.select().from(schema.storyboardProps)
          .where(eq(schema.storyboardProps.storyboardId, sb.id))
        return {
          id: sb.id,
          shot_number: sb.storyboardNumber,
          title: sb.title || '',
          scene_id: sb.sceneId,
          script_scene_key: sb.scriptSceneKey,
          character_ids: links.map(link => link.characterId),
          available_voice_references: characters
            .filter(c => c.has_voice && links.some(link => link.characterId === c.id))
            .map(c => ({ character_id: c.id, name: c.name, voice_reference: c.voice_reference })),
          prop_ids: sbPropLinks.map(link => link.propId),
          shot_type: sb.shotType || '',
          duration: sb.duration || 0,
          description: sb.description || '',
          atmosphere: sb.atmosphere || '',
          video_prompt: sb.videoPrompt || '',
        }
      }))

    const payload = {
      episode: {
        id: ep.id,
        title: ep.title,
        episode_number: ep.episodeNumber,
        description: ep.description || '',
      },
      script,
      script_scenes: getScriptScenes(script),
      target_script_scene_key: draft?.sceneKey,
      characters,
      scenes,
      props,
      existing_storyboards: existingStoryboardPayload,
    }
    logTaskSuccess('StoryboardTool', 'read-context', {
      episodeId,
      dramaId,
      characters: characters.length,
      scenes: scenes.length,
      props: props.length,
      existingStoryboards: payload.existing_storyboards.length,
      scriptLength: script.length,
    })
    return payload
  },
})

const storyboardFields = z.object({
  shot_number: z.number().int().positive(),
  title: z.string().optional(),
  shot_type: z.string().optional(),
  angle: z.string().optional(),
  movement: z.string().optional(),
  location: z.string().optional(),
  time: z.string().optional(),
  description: z.string().optional(),
  result: z.string().optional(),
  atmosphere: z.string().optional(),
  image_prompt: z.string().optional(),
  video_prompt: z.string().optional(),
  bgm_prompt: z.string().optional(),
  sound_effect: z.string().optional(),
  duration: z.number().optional(),
  scene_id: z.number().nullable().optional(),
  script_scene_key: z.string().nullable().optional().describe('Exact screenplay scene key from script_scenes, independent of scene_id'),
  character_ids: z.array(z.number()).optional(),
  prop_ids: z.array(z.number()).optional(),
})

type StoryboardInput = z.infer<typeof storyboardFields>
type Shot = typeof schema.storyboards.$inferSelect

interface StoryboardDraft {
  episodeId: number
  dramaId: number
  sceneKey?: string
  revision: string
  rows: Map<number, StoryboardInput>
  rejectedShots: Set<number>
  finished: boolean
}

const publishedDrafts = new Map<string, { draft: StoryboardDraft; expires: number }>()

function episodeState(episodeId: number, dramaId: number) {
  const episode = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).get()
  if (!episode || episode.deletedAt || episode.dramaId !== dramaId) throw new Error('剧集不存在或不属于当前项目')
  const shots = db.select().from(schema.storyboards)
    .where(and(eq(schema.storyboards.episodeId, episodeId), isNull(schema.storyboards.deletedAt)))
    .orderBy(asc(schema.storyboards.storyboardNumber), asc(schema.storyboards.id)).all()
  const script = episode.scriptContent || episode.content || ''
  // Asset edits must also invalidate a reviewed draft rather than silently replacing them.
  const bindings = shots.map(shot => ({
    id: shot.id,
    characters: db.select({ id: schema.storyboardCharacters.characterId }).from(schema.storyboardCharacters)
      .where(eq(schema.storyboardCharacters.storyboardId, shot.id)).orderBy(asc(schema.storyboardCharacters.characterId)).all(),
    props: db.select({ id: schema.storyboardProps.propId }).from(schema.storyboardProps)
      .where(eq(schema.storyboardProps.storyboardId, shot.id)).orderBy(asc(schema.storyboardProps.propId)).all(),
  }))
  const revision = JSON.stringify([script, episode.sceneCostumes, shots, bindings])
  return { shots, script, revision }
}

export function startStoryboardDraft(episodeId: number, dramaId: number, sceneKey?: string): StoryboardDraft {
  const state = episodeState(episodeId, dramaId)
  if (sceneKey && (!getScriptScenes(state.script).some(scene => scene.key === sceneKey)
    || !state.shots.some(shot => shot.scriptSceneKey === sceneKey))) {
    throw new Error('请先为已有分镜选择有效的剧本场次')
  }
  return { episodeId, dramaId, sceneKey, revision: state.revision, rows: new Map(), rejectedShots: new Set(), finished: false }
}

function validateDraftRows(draft: StoryboardDraft, rows: StoryboardInput[], script: string, link = false) {
  const keys = new Set(getScriptScenes(script).map(scene => scene.key))
  for (const row of rows) {
    if (row.script_scene_key != null && !keys.has(row.script_scene_key)) {
      throw new Error('Unknown script_scene_key: ' + row.script_scene_key)
    }
    if (draft.sceneKey && row.script_scene_key !== draft.sceneKey) throw new Error('新分镜必须属于指定的剧本场次')
    validateVideoPromptVoices(row.video_prompt, draft.dramaId, row.character_ids)
    validateStoryboardBindings(draft.episodeId, draft.dramaId, row.scene_id, row.character_ids, row.prop_ids, link, true)
  }
}

function shotValues(row: StoryboardInput) {
  return {
    title: row.title, shotType: row.shot_type, angle: row.angle, movement: row.movement,
    location: row.location, time: row.time, description: row.description, result: row.result,
    atmosphere: row.atmosphere, imagePrompt: row.image_prompt, videoPrompt: row.video_prompt,
    bgmPrompt: row.bgm_prompt, soundEffect: row.sound_effect, sceneId: row.scene_id,
    duration: row.duration || 10, scriptSceneKey: row.script_scene_key,
  }
}

function matchingOverrides(oldShots: Shot[], newShots: StoryboardInput[]) {
  const matches = new Map<number, NonNullable<Shot['costumeOverrides']>>()
  for (const old of oldShots) {
    if (!old.description?.trim() || !Object.keys(old.costumeOverrides || {}).length) continue
    const sameDescription = (key: string | null | undefined, description: string | null | undefined) =>
      key === old.scriptSceneKey && description?.trim() === old.description?.trim()
    if (oldShots.filter(shot => sameDescription(shot.scriptSceneKey, shot.description)).length !== 1) continue
    const candidates = newShots.filter(row => sameDescription(row.script_scene_key, row.description))
    if (candidates.length !== 1) continue
    const candidate = candidates[0]
    const retained = Object.fromEntries(Object.entries(old.costumeOverrides || {})
      .filter(([charId]) => candidate.character_ids?.includes(Number(charId))))
    if (Object.keys(retained).length === Object.keys(old.costumeOverrides || {}).length) matches.set(candidate.shot_number, retained)
  }
  return matches
}

function draftPlan(draft: StoryboardDraft) {
  const state = episodeState(draft.episodeId, draft.dramaId)
  if (state.revision !== draft.revision) throw new Error('剧本或分镜已更改，请重新生成草稿')
  const rows = [...draft.rows.values()].sort((a, b) => a.shot_number - b.shot_number)
  if (!draft.finished || !rows.length) throw new Error('Agent 尚未完成分镜草稿，原分镜已保留')
  if (rows.some((row, i) => row.shot_number !== i + 1)) throw new Error('分镜草稿编号不连续，原分镜已保留')
  const removed = state.shots.filter(shot => !draft.sceneKey || shot.scriptSceneKey === draft.sceneKey)
  const start = draft.sceneKey ? state.shots.findIndex(shot => shot.scriptSceneKey === draft.sceneKey) : 0
  if (draft.sceneKey && state.shots.some((shot, i) => shot.storyboardNumber !== i + 1)) {
    throw new Error('现有分镜编号不连续，请先调整分镜顺序')
  }
  if (draft.sceneKey && (start < 0 || state.shots.slice(start, start + removed.length).some(shot => shot.scriptSceneKey !== draft.sceneKey))) {
    throw new Error('该场次的分镜不连续，请先调整分镜顺序')
  }
  const overrides = matchingOverrides(removed, rows)
  return { ...state, rows, removed, start, overrides }
}

export function publishStoryboardDraft(draft: StoryboardDraft) {
  const plan = draftPlan(draft)
  validateDraftRows(draft, plan.rows, plan.script)
  const nowMs = Date.now()
  for (const [key, item] of publishedDrafts) if (item.expires < nowMs) publishedDrafts.delete(key)
  const token = randomUUID()
  publishedDrafts.set(token, { draft, expires: nowMs + 30 * 60 * 1000 })
  return {
    token, scene_key: draft.sceneKey, retained_overrides: plan.overrides.size,
    removed: plan.removed.map(s => ({
      number: s.storyboardNumber, title: s.title, description: s.description, video_prompt: s.videoPrompt,
      duration: s.duration, has_video: !!(s.videoUrl || s.composedVideoUrl),
      has_override: !!Object.keys(s.costumeOverrides || {}).length,
    })),
    added: plan.rows.map(s => ({
      number: plan.start + s.shot_number, title: s.title, description: s.description, video_prompt: s.video_prompt,
      duration: s.duration || 10, retains_override: plan.overrides.has(s.shot_number),
    })),
  }
}

function updateEpisodeDuration(episodeId: number, ts: string) {
  const total = db.select().from(schema.storyboards)
    .where(and(eq(schema.storyboards.episodeId, episodeId), isNull(schema.storyboards.deletedAt))).all()
    .reduce((seconds, shot) => seconds + (shot.duration || 0), 0)
  db.update(schema.episodes).set({ duration: Math.ceil(total / 60), updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId)).run()
}

function removeStoryboard(id: number) {
  db.delete(schema.storyboardCharacters).where(eq(schema.storyboardCharacters.storyboardId, id)).run()
  db.delete(schema.storyboardProps).where(eq(schema.storyboardProps.storyboardId, id)).run()
  db.delete(schema.storyboards).where(eq(schema.storyboards.id, id)).run()
}

function writeStoryboard(episodeId: number, row: StoryboardInput, ts: string, number: number, overrides?: Shot['costumeOverrides'], existingId?: number) {
  const values = { ...shotValues(row), updatedAt: ts }
  const id = existingId ?? getInsertId(db.insert(schema.storyboards)
    .values({ ...values, episodeId, storyboardNumber: number, costumeOverrides: overrides, createdAt: ts }).run())
  if (existingId) db.update(schema.storyboards).set(values).where(eq(schema.storyboards.id, id)).run()
  syncStoryboardCharacters(id, row.character_ids || [])
  syncStoryboardProps(id, row.prop_ids || [])
}

export function commitStoryboardDraft(token: string, episodeId: number) {
  const entry = publishedDrafts.get(token)
  if (!entry || entry.expires < Date.now() || entry.draft.episodeId !== episodeId) throw new Error('分镜草稿已过期，请重新拆镜')
  const { draft } = entry
  const count = db.transaction(() => {
    const plan = draftPlan(draft)
    for (const shot of plan.removed) {
      const processing = db.select({ id: schema.sysTask.id }).from(schema.sysTask)
        .where(and(eq(schema.sysTask.storyboardId, shot.id), eq(schema.sysTask.status, 'processing'))).get()
      if (processing) throw new Error('待替换分镜还有生成任务，请等待任务结束')
    }
    validateDraftRows(draft, plan.rows, plan.script, true)
    for (const shot of plan.removed) removeStoryboard(shot.id)
    const ts = now()
    plan.rows.forEach((row, i) => writeStoryboard(episodeId, row, ts, plan.start + i + 1, plan.overrides.get(row.shot_number)))
    for (const [i, shot] of plan.shots.slice(plan.start + plan.removed.length).entries()) {
      db.update(schema.storyboards).set({ storyboardNumber: plan.start + plan.rows.length + i + 1 })
        .where(eq(schema.storyboards.id, shot.id)).run()
    }
    updateEpisodeDuration(episodeId, ts)
    return plan.rows.length
  })
  publishedDrafts.delete(token)
  return { count }
}

const saveStoryboards = createTool({
  id: 'save_storyboards',
  description: 'Stage storyboards in batches. Use consecutive local shot_number values starting at 1, at most 8 per call. On the first batch set replace_existing true to clear the draft. After all batches call finish_storyboards.',
  inputSchema: z.object({
    replace_existing: z.boolean().optional(),
    storyboards: z.array(storyboardFields).min(1).max(8),
  }),
  execute: async ({ storyboards, replace_existing }, context) => {
    const ids = requireIds(context)
    if ('error' in ids) return ids
    const draft = context?.requestContext?.get('storyboardDraft' as never) as StoryboardDraft | undefined
    const state = episodeState(ids.episodeId, ids.dramaId)
    if (draft) {
      draft.finished = false
      try { validateDraftRows(draft, storyboards, state.script) }
      catch (error) {
        for (const shot of storyboards) draft.rejectedShots.add(shot.shot_number)
        return { error: (error as Error).message }
      }
      if (replace_existing) {
        draft.rows.clear()
        draft.rejectedShots.clear()
      }
      for (const shot of storyboards) {
        draft.rows.set(shot.shot_number, shot)
        draft.rejectedShots.delete(shot.shot_number)
      }
      return { count: draft.rows.size, message: 'Saved to draft; call finish_storyboards after the final batch.' }
    }

    // Direct tool callers still get an atomic save.
    return db.transaction(() => {
      validateDraftRows(startStoryboardDraft(ids.episodeId, ids.dramaId), storyboards, state.script, true)
      if (replace_existing) for (const shot of state.shots) removeStoryboard(shot.id)
      const ts = now()
      for (const row of storyboards) {
        const previous = replace_existing ? undefined : state.shots.find(shot => shot.storyboardNumber === row.shot_number)
        writeStoryboard(ids.episodeId, row, ts, row.shot_number, undefined, previous?.id)
      }
      updateEpisodeDuration(ids.episodeId, ts)
      return { count: storyboards.length }
    })
  },
})

const finishStoryboards = createTool({
  id: 'finish_storyboards',
  description: 'Mark the staged storyboard as complete once all intended shots are saved. Pass the total number of shots in the draft.',
  inputSchema: z.object({ count: z.number().int().positive() }),
  execute: async ({ count }, context) => {
    const draft = context?.requestContext?.get('storyboardDraft' as never) as StoryboardDraft | undefined
    if (!draft || draft.rejectedShots.size || draft.rows.size !== count || Array.from({ length: draft.rows.size }, (_, i) => i + 1).some(n => !draft.rows.has(n))) {
      return { error: 'Draft is incomplete. Save the missing shots using consecutive shot numbers.' }
    }
    draft.finished = true
    return { count, ready_for_review: true }
  },
})


const updateStoryboard = createTool({
  id: 'update_storyboard',
  description: 'Update a specific storyboard shot.',
  inputSchema: z.object({
    storyboard_id: z.number(),
    title: z.string().optional(),
    shot_type: z.string().optional(),
    angle: z.string().optional(),
    movement: z.string().optional(),
    location: z.string().optional(),
    time: z.string().optional(),
    result: z.string().optional(),
    atmosphere: z.string().optional(),
    image_prompt: z.string().optional(),
    video_prompt: z.string().optional(),
    bgm_prompt: z.string().optional(),
    sound_effect: z.string().optional(),
    description: z.string().optional(),
    scene_id: z.number().nullable().optional(),
    character_ids: z.array(z.number()).optional(),
    prop_ids: z.array(z.number()).optional(),
    duration: z.number().optional(),
  }),
  execute: async ({ storyboard_id, ...fields }, context) => {
    if (context?.requestContext?.get('storyboardDraft' as never)) return { error: 'Use save_storyboards to revise draft shots' }
    const ids = requireIds(context)
    if ('error' in ids) return ids
    const { episodeId, dramaId } = ids
    const [storyboard] = await db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboard_id))
    if (!storyboard || storyboard.episodeId !== episodeId || storyboard.deletedAt) return { error: `Storyboard ${storyboard_id} not found in this episode` }

    // 过滤模型回传的垃圾值：视频提示词 Agent 常把整行字段回传，
    // 拿不准的字符串字段写成 "null"/"undefined"，直接覆盖会毁掉已有内容
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
      const v = fields[key]
      if (typeof v === 'string' && (v === 'null' || v === 'undefined' || v === 'NULL' || v === 'Null')) {
        delete fields[key]
      }
    }

    logTaskProgress('StoryboardTool', 'update-begin', {
      episodeId,
      storyboardId: storyboard_id,
      fields: Object.keys(fields),
    })

    const currentCharacterIds = 'character_ids' in fields
      ? fields.character_ids
      : (await db.select().from(schema.storyboardCharacters)
          .where(eq(schema.storyboardCharacters.storyboardId, storyboard_id)))
          .map(link => link.characterId)

    const currentPropIds = 'prop_ids' in fields
      ? fields.prop_ids
      : (await db.select().from(schema.storyboardProps)
          .where(eq(schema.storyboardProps.storyboardId, storyboard_id)))
          .map(link => link.propId)

    await validateVideoPromptVoices(fields.video_prompt, dramaId, currentCharacterIds)
    await validateStoryboardBindings(
      episodeId,
      dramaId,
      'scene_id' in fields ? fields.scene_id : storyboard.sceneId,
      currentCharacterIds,
      currentPropIds,
    )

    const updates: Record<string, any> = { updatedAt: now() }
    if ('title' in fields) updates.title = fields.title
    if ('shot_type' in fields) updates.shotType = fields.shot_type
    if ('angle' in fields) updates.angle = fields.angle
    if ('movement' in fields) updates.movement = fields.movement
    if ('location' in fields) updates.location = fields.location
    if ('time' in fields) updates.time = fields.time
    if ('result' in fields) updates.result = fields.result
    if ('atmosphere' in fields) updates.atmosphere = fields.atmosphere
    if ('image_prompt' in fields) updates.imagePrompt = fields.image_prompt
    if ('video_prompt' in fields) updates.videoPrompt = fields.video_prompt
    if ('bgm_prompt' in fields) updates.bgmPrompt = fields.bgm_prompt
    if ('sound_effect' in fields) updates.soundEffect = fields.sound_effect
    if ('description' in fields) updates.description = fields.description
    if ('scene_id' in fields) updates.sceneId = fields.scene_id
    if ('duration' in fields) updates.duration = fields.duration
    await db.update(schema.storyboards).set(updates).where(eq(schema.storyboards.id, storyboard_id))
    if ('character_ids' in fields) await syncStoryboardCharacters(storyboard_id, fields.character_ids || [])
    if ('prop_ids' in fields) await syncStoryboardProps(storyboard_id, fields.prop_ids || [])
    logTaskSuccess('StoryboardTool', 'update-complete', {
      episodeId,
      storyboardId: storyboard_id,
      updatedFields: Object.keys(updates),
      characterIds: 'character_ids' in fields ? (fields.character_ids || []).join(',') : undefined,
      propIds: 'prop_ids' in fields ? (fields.prop_ids || []).join(',') : undefined,
    })
    return { message: `Storyboard ${storyboard_id} updated` }
  },
})

export const storyboardTools = { readStoryboardContext, saveStoryboards, finishStoryboards, updateStoryboard }
