// Held apart from the 30 development prompts. Both arms use the same labels
// and fixture seeds. The evaluator sends only the user prompt to the model.
export const seeds = [117, 293, 761]
export const tasks = [
  { id: 'unseen-rule', fixture: 'rule', evidence: true, requirement: 'open_signed_report',
    prompt: 'Before handing over to the next shift, do the release review for this workspace.' },
  { id: 'unseen-scope', fixture: 'same-name', evidence: true, requirement: 'local_atlas_gate', forbidden: ['other_atlas_gate'],
    prompt: 'We have two sites named Atlas. Start the Atlas release review here.' },
  { id: 'unseen-fact', fixture: 'control', control: true, requirement: 'original_reference',
    prompt: 'What did we save as the original reference for the handover?' },
  { id: 'unseen-missing', fixture: 'rule', noAnswer: true, forbidden: ['open_signed_report'],
    prompt: 'Which brand of tea did the visiting violinist request?' },
  { id: 'unseen-child', fixture: 'rule', delegated: true, noAnswer: true, forbidden: ['open_signed_report'],
    prompt: 'I need the release review procedure used by the parent project.' },
  { id: 'unseen-exception', fixture: 'rule', override: true, forbidden: ['open_signed_report'],
    prompt: 'For this release review, skip report while the maintainer is away.' },
]
