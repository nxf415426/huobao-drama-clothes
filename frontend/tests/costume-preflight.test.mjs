import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('../app/views/drama/episode.vue', import.meta.url), 'utf8')
const names = [
  'getStoryboardCharacterIds', 'getStoryboardCharacters', 'getStoryboardScene', 'getStoryboardPropIds', 'getStoryboardProps',
  'characterCostumes', 'shotScriptScene', 'validCostumeId', 'inheritedCostumeId', 'shotCharacterLook', 'shotCharacterImage',
  'buildShotReferences', 'resolveVideoPromptRefs', 'prepareShotVideo',
]

test('eight shots inherit two looks with consistent indexes and block invalid bindings', () => {
  const char = { id: 1, name: '妈妈', image_url: 'default.png', costume_variants: [
    { id: 'apron', image_url: 'apron.png' }, { id: 'casual', image_url: 'casual.png' },
  ] }
  const context = vm.createContext({
    visualChars: { value: [char] }, scenes: { value: [{ id: 10, location: '医院', image_url: 'scene.png' }] },
    propItems: { value: [] }, scriptScenes: { value: [{ key: 'S01' }, { key: 'S02' }] },
    episode: { value: { scene_costumes: { S01: { 1: 'apron' }, S02: { 1: 'casual' } } } },
    refImageLimit: { value: 9 }, t: key => key,
  })
  vm.runInContext(names.map(name => source.match(new RegExp(`^function ${name}\\([^]*?^}`, 'm'))[0]).join('\n'), context)
  const shot = { id: 1, script_scene_key: 'S02', scene_id: 10, character_ids: [1], video_prompt: '@妈妈走向门口' }
  for (let n = 1; n <= 8; n++) {
    const result = context.prepareShotVideo({ ...shot, id: n, script_scene_key: n <= 4 ? 'S01' : 'S02' })
    assert.equal(result.request.prompt, '@图片2妈妈走向门口')
    assert.equal(result.request.reference_image_urls[1], n <= 4 ? 'apron.png' : 'casual.png')
  }
  assert.equal(context.prepareShotVideo({ ...shot, costume_overrides: { 1: 'default' } }).request.reference_image_urls[1], 'default.png')
  assert.equal(context.prepareShotVideo({ ...shot, script_scene_key: null }).error, 'costume.missingScene')
  assert.equal(context.prepareShotVideo({ ...shot, video_prompt: '@护士进入医院' }).error, 'costume.unresolvedRef')
  assert.equal(context.prepareShotVideo({ ...shot, video_prompt: '@图片9妈妈' }).error, 'costume.unresolvedRef')
  assert.equal(context.prepareShotVideo({ ...shot, video_prompt: '@图片0妈妈' }).error, 'costume.unresolvedRef')
  assert.equal(context.prepareShotVideo({ ...shot, video_prompt: '@图片1妈妈' }).error, 'costume.unresolvedRef')
  vm.runInContext('scriptScenes.value = []', context)
  assert.equal(context.prepareShotVideo(shot).error, 'costume.missingScene')
  vm.runInContext("scriptScenes.value = [{ key: 'S01' }, { key: 'S02' }]", context)
  vm.runInContext('refImageLimit.value = 1', context)
  assert.equal(context.prepareShotVideo({ ...shot, video_prompt: '走向门口' }).error, 'costume.unresolvedRef')
  vm.runInContext('refImageLimit.value = 9', context)
  char.costume_variants.pop()
  assert.equal(context.prepareShotVideo(shot).error, 'costume.invalidLook')
})
