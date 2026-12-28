import { and, desc, eq, isNull, lt } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { scriptSceneSections } from '../utils/script-scenes.js'

function words(input: string) {
  return [...new Set(input.toLowerCase().split(/[\s,，、;；]+/).filter(Boolean))].slice(0, 12)
}

export function findContinuityEvidence(storyboardId: number, keywords: string, aliases = '') {
  const terms = words(keywords)
  if (!terms.length) throw new Error('请输入至少一个检索关键词')
  const shot = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).get()
  if (!shot || shot.deletedAt) throw new Error('分镜不存在')
  const episode = db.select().from(schema.episodes).where(eq(schema.episodes.id, shot.episodeId)).get()
  if (!episode || episode.deletedAt) throw new Error('剧集不存在')
  const characters = db.select({ name: schema.characters.name })
    .from(schema.storyboardCharacters)
    .innerJoin(schema.characters, eq(schema.storyboardCharacters.characterId, schema.characters.id))
    .where(and(eq(schema.storyboardCharacters.storyboardId, shot.id), eq(schema.characters.dramaId, episode.dramaId), isNull(schema.characters.deletedAt))).all()
  const history = db.select().from(schema.episodes).where(and(
    eq(schema.episodes.dramaId, episode.dramaId), lt(schema.episodes.episodeNumber, episode.episodeNumber), isNull(schema.episodes.deletedAt),
  )).orderBy(desc(schema.episodes.episodeNumber)).all()
  const characterNames = [...characters.map(character => character.name.toLowerCase()), ...words(aliases)]

  const matches = history.flatMap(previous => {
    const script = previous.scriptContent ?? previous.content ?? ''
    const sections = scriptSceneSections(script)
    const sources = sections.length ? sections : [{ key: null, title: previous.title, text: script }]
    return sources.flatMap(source => {
      const lower = source.text.toLowerCase()
      if (characterNames.length && !characterNames.some(name => lower.includes(name))) return []
      const found = terms.filter(term => lower.includes(term))
      if (!found.length) return []
      const start = Math.max(0, Math.min(...found.map(term => lower.indexOf(term))) - 150)
      return [{
        id: `${previous.id}:${source.key || 'script'}`, episode_number: previous.episodeNumber,
        scene_key: source.key, title: source.title, quote: source.text.slice(start, start + 480).trim(), score: found.length,
      }]
    })
  }).sort((a, b) => b.score - a.score || b.episode_number - a.episode_number).slice(0, 5)

  // Include the relevant current screenplay passage so the model can reason about explicit time jumps and scene intent.
  const currentScript = episode.scriptContent ?? episode.content ?? ''
  const currentSections = scriptSceneSections(currentScript)
  const currentSection = currentSections.find(section => section.key === shot.scriptSceneKey)
  const currentScene = currentSection
    ? { key: currentSection.key, title: currentSection.title, quote: currentSection.text.slice(0, 1200) }
    : currentSections.length === 0 && currentScript.trim()
      ? { key: null, title: episode.title, quote: currentScript.slice(0, 1200) }
      : null
  return {
    episode_id: episode.id, drama_id: episode.dramaId,
    current: { episode_number: episode.episodeNumber, scene: currentScene, title: shot.title, description: shot.description, video_prompt: shot.videoPrompt, characters: characters.map(character => character.name) },
    evidence: matches.map(({ score: _score, ...source }) => source),
  }
}
