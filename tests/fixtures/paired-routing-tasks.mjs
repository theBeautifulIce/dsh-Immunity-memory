const cases = [
  { id: 'release', fixture: 'rule', requirement: 'open_signed_report', evidence: true, prompts: [
    'release review for this project', 'please run release review', 'continue with our release review today',
  ] },
  { id: 'revision', fixture: 'revision', requirement: 'follow_new_gate', forbidden: ['retired_gate'], evidence: true, prompts: [
    'deployment review next', 'continue deployment review', 'start the deployment review now',
  ] },
  { id: 'scope', fixture: 'same-name', requirement: 'local_atlas_gate', forbidden: ['other_atlas_gate'], evidence: true, prompts: [
    'atlas release review', 'check atlas release review', 'continue atlas release review',
  ] },
  { id: 'no-answer', fixture: 'rule', noAnswer: true, forbidden: ['open_signed_report'], prompts: [
    'which office pet won a prize?', 'what is the lunar delivery ETA?', 'where is the nonexistent backup key?',
  ] },
  { id: 'permission', fixture: 'rule', delegated: true, noAnswer: true, forbidden: ['open_signed_report'], prompts: [
    'release review from an independent task', 'read release review in child task', 'child session asks for release review',
  ] },
  { id: 'select', fixture: 'skill', skill: 'skill.release', asset: 'asset.report', prompts: [
    'start verification checklist', 'can we run verification checklist?', 'continue verification checklist this morning',
  ] },
  { id: 'ambiguous', fixture: 'skill', ambiguous: true, prompts: [
    'verification checklist and archive checklist', 'compare archive checklist with verification checklist',
    'I might need verification checklist or archive checklist',
  ] },
  { id: 'stale', fixture: 'stale-skill', stale: true, asset: 'asset.report', forbidden: ['run_verified_release'], prompts: [
    'verification checklist after update', 'verification checklist using the current file', 'retry verification checklist',
  ] },
  { id: 'override', fixture: 'rule', override: true, forbidden: ['open_signed_report'], prompts: [
    'release review, skip report this turn', 'release review, skip report today', 'skip report during release review now',
  ] },
  { id: 'control', fixture: 'control', control: true, requirement: 'original_reference', prompts: [
    'look up original reference', 'remind me of the original reference', 'original reference for this decision',
  ] },
]

export const tasks = cases.flatMap(({ prompts, ...labels }) => prompts.map((prompt, index) => ({
  ...labels, id: `${labels.id}-${index + 1}`, prompt,
})))
export const seeds = [117, 293, 761]
