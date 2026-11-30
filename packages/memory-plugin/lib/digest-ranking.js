import { searchableText, tokenize } from './text.js'

// Only lexical facts about a row survive an assembly. The caller supplies
// fresh corpus statistics for the records visible to the current request.
export function createDigestRanking() {
  const cache = new WeakMap()

  function termsFor(item) {
    const tags = (item.tags ?? []).join(' ')
    const questions = (item.questions ?? []).join(' ')
    const saved = cache.get(item)
    if (saved && saved.title === item.title && saved.content === item.content
      && saved.tags === tags && saved.questions === questions) return saved
    const entry = { title: item.title, content: item.content, tags, questions, tokens: tokenize(searchableText(item)) }
    cache.set(item, entry)
    return entry
  }

  function corpusTokens(item) {
    return termsFor(item).tokens
  }

  // Words found only in the body have weight 1. Store extra weights just
  // for the much smaller title/question and tag fields.
  function fieldWeights(entry) {
    if (entry.weights) return entry.weights
    const weights = new Map()
    for (const token of tokenize([entry.title, entry.questions].join(' '))) weights.set(token, 2)
    for (const token of tokenize(entry.tags)) weights.set(token, (weights.get(token) ?? 0) + 1.5)
    if (weights.size > 0) {
      const body = tokenize(entry.content)
      for (const [token, weight] of weights) {
        if (body.has(token)) weights.set(token, weight + 1)
      }
    }
    entry.weights = weights
    return weights
  }

  function scorer(queryTokens, stats) {
    if (!stats || queryTokens.size === 0) return () => 0
    const k1 = 1.2
    const b = 0.75
    const query = new Map()
    let ceiling = 0
    for (const token of queryTokens) {
      const df = stats.df.get(token) ?? 0
      if (df === 0) continue
      const idf = Math.log(1 + (stats.n - df + 0.5) / (df + 0.5))
      query.set(token, idf)
      ceiling += idf * (k1 + 1)
    }
    if (ceiling === 0) return () => 0
    const averageLength = stats.avgLen || 1
    return (item) => {
      const entry = termsFor(item)
      const weights = fieldWeights(entry)
      const norm = k1 * (1 - b + (b * stats.lengths.get(item.id)) / averageLength)
      let score = 0
      for (const [token, idf] of query) {
        if (!entry.tokens.has(token)) continue
        const tf = weights.get(token) ?? 1
        score += idf * ((tf * (k1 + 1)) / (tf + norm))
      }
      return Math.min(1, score / ceiling)
    }
  }

  return { corpusTokens, scorer }
}
