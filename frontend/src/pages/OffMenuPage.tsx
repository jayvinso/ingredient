import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import ThemeControls from '../components/kitchen/ThemeControls'
import type { CatalogRecipe } from '../components/recipatico/recipeCatalog'
import catalogUrl from '../components/recipatico/data/recipe-catalog.json?url'
import './HomePage.css'
import './OffMenuPage.css'

type Score =
  | {
      score: number
      article: null
    }
  | {
      score: number
      article: string
      url: string
      similarity: number
      dailyViews: number
      period: string
    }

type Entry = Score & {
  id: string
  title: string
  ingredient: string
  ingredientMatched: boolean
}

const ROUNDS = 5
const PROMPT_POOL_SIZE = 30
const MIN_RECIPE_MATCHES = 10

const apiBase = (import.meta.env.VITE_RECIPE_API_BASE_URL || '/api')
  .replace(/\/+$/, '')

const key = (text: string) =>
  text.trim().toLowerCase().replace(/\s+/g, ' ')

const INGREDIENT_NOISE = new Set((
  'a an and or of the to for in on with s fresh dried dry ground chopped diced sliced ' +
  'minced crushed grated shredded finely lightly small medium large ' +
  'red green white black yellow brown'
).split(' '))

function ingredientWords(text: string) {
  const words = key(text)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .match(/[a-z]+/g) || []

  return words
    .filter(word => !INGREDIENT_NOISE.has(word))
    .flatMap(word => [
      word,
      word.replace(/s$/, ''),
      word.replace(/es$/, ''),
      word.replace(/ies$/, 'y'),
    ])
    .filter(Boolean)
}

function contains(recipe: CatalogRecipe, ingredient: string) {
  const wanted = new Set(ingredientWords(ingredient))

  return Object.entries(recipe.ingredients).some(
    ([name, weight]) =>
      weight > 0 &&
      ingredientWords(name).some(word => wanted.has(word)),
  )
}

function pickRounds(ingredients: string[]) {
  const shuffled = [...ingredients]

  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }

  return shuffled.slice(0, ROUNDS)
}

export default function OffMenuPage() {
  const [catalog, setCatalog] = useState<CatalogRecipe[]>([])
  const [prompts, setPrompts] = useState<string[]>([])
  const [ingredientPool, setIngredientPool] = useState<string[]>([])
  const [round, setRound] = useState(0)
  const [entries, setEntries] = useState<Entry[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      try {
        const [recipeResponse, ingredientResponse] = await Promise.all([
          fetch(catalogUrl, {
            signal: controller.signal,
          }),
          fetch(`${apiBase}/random/ingredients?number=100`, {
            signal: controller.signal,
            cache: 'no-store',
          }),
        ])

        if (!recipeResponse.ok) {
          throw new Error('Could not load the recipe catalog.')
        }

        if (!ingredientResponse.ok) {
          throw new Error('Could not load the ingredient list.')
        }

        const recipes: CatalogRecipe[] = await recipeResponse.json()
        const names: string[] = await ingredientResponse.json()

        if (controller.signal.aborted) return

        const ranked = [...new Set(names.map(key))]
          .filter(Boolean)
          .map(name => ({ name, count: 0 }))

        const candidatesByWord = new Map<string, number[]>()

        ranked.forEach(({ name }, index) => {
          for (const word of new Set(ingredientWords(name))) {
            const candidates = candidatesByWord.get(word) || []
            candidates.push(index)
            candidatesByWord.set(word, candidates)
          }
        })

        const cachedMatches = new Map<string, number[]>()

        for (let i = 0; i < recipes.length; i++) {
          if (controller.signal.aborted) return

          const matched = new Set<number>()

          for (const [name, weight] of Object.entries(recipes[i].ingredients)) {
            if (!(weight > 0)) continue

            let matches = cachedMatches.get(name)

            if (!matches) {
              const found = new Set<number>()

              for (const word of ingredientWords(name)) {
                for (const index of candidatesByWord.get(word) || []) {
                  found.add(index)
                }
              }

              matches = [...found]
              cachedMatches.set(name, matches)
            }

            for (const index of matches) {
              matched.add(index)
            }
          }

          for (const index of matched) {
            ranked[index].count++
          }

          if (i % 250 === 249) {
            await new Promise<void>(resolve => setTimeout(resolve, 0))
          }
        }

        const available = ranked
          .filter(({ count }) => count >= MIN_RECIPE_MATCHES)
          .sort((a, b) =>
            b.count - a.count || a.name.localeCompare(b.name),
          )
          .slice(0, PROMPT_POOL_SIZE)
          .map(({ name }) => name)

        if (available.length < ROUNDS) {
          throw new Error(
            `Not enough ingredients match at least ${MIN_RECIPE_MATCHES} recipes. Refresh to try another set.`,
          )
        }

        if (!controller.signal.aborted) {
          setCatalog(recipes)
          setIngredientPool(available)
          setPrompts(pickRounds(available))
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof Error
              ? cause.message
              : 'Could not load the game.',
          )
        }
      }
    }

    void load()

    return () => controller.abort()
  }, [])

  useEffect(() => () => request.current?.abort(), [])

  const finished = round === ROUNDS
  const ingredient = prompts[round] || ''
  const result = entries[round]
  const total = entries.reduce((sum, entry) => sum + entry.score, 0)

  const suggestions = useMemo(() => {
    const query = key(input)

    return query.length < 2
      ? []
      : catalog
          .filter(recipe => key(recipe.title).includes(query))
          .slice(0, 8)
  }, [catalog, input])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (request.current || result || finished || !ingredient) return

    const recipe = catalog.find(
      candidate => key(candidate.title) === key(input),
    )

    if (!recipe) {
      setError('Choose a recipe from the suggestions.')
      return
    }

    if (entries.some(entry => entry.id === recipe.id)) {
      setError('You already played that recipe. Choose another.')
      return
    }

    setError('')

    const guess = {
      id: recipe.id,
      title: recipe.title,
      ingredient,
    }

    if (!contains(recipe, ingredient)) {
      setEntries(previous => [
        ...previous,
        {
          ...guess,
          score: 0,
          article: null,
          ingredientMatched: false,
        },
      ])
      return
    }

    const controller = new AbortController()
    request.current = controller
    setBusy(true)

    try {
      const response = await fetch(
        `${apiBase}/obscurity?title=${encodeURIComponent(recipe.title)}`,
        { signal: controller.signal },
      )

      const data = await response.json().catch(() => ({
        error:
          'The scorer is unavailable. Check that the Django backend is running.',
      }))

      if (!response.ok || !Number.isFinite(data.score)) {
        throw new Error(
          data.error || 'Could not score this recipe. Please retry.',
        )
      }

      if (!controller.signal.aborted) {
        setEntries(previous => [
          ...previous,
          {
            ...data,
            ...guess,
            ingredientMatched: true,
          },
        ])
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not score this recipe. Please retry.',
        )
      }
    } finally {
      request.current = null

      if (!controller.signal.aborted) {
        setBusy(false)
      }
    }
  }

  function replay() {
    setPrompts(pickRounds(ingredientPool))
    setRound(0)
    setEntries([])
    setInput('')
    setError('')
  }

  return (
    <main className="home-page off-menu" tabIndex={-1}>
      <div className="home-page__content">
        <a href="#/">← All experiences</a>

        <div className="home-page__toolbar">
          <ThemeControls />
        </div>

        <header className="home-page__header">
          <p className="home-page__brand">Ingredient</p>
          <h1>Off Menu</h1>
          <p>Five ingredients. Find the most obscure recipes.</p>
        </header>

        <section className="home-page__card off-menu__play">
          {!catalog.length ? (
            <p role={error ? 'alert' : 'status'}>
              {error || 'Loading recipes…'}
            </p>
          ) : finished ? (
            <>
              <h2>Table complete</h2>

              <p className="off-menu__score">
                {total}
                <small> / 500</small>
              </p>

              <ol>
                {entries.map(entry => (
                  <li key={entry.id}>
                    {entry.title} — <strong>{entry.score}</strong>
                  </li>
                ))}
              </ol>

              <button type="button" onClick={replay}>
                Play again
              </button>
            </>
          ) : (
            <>
              <p className="home-page__eyebrow">
                Round {round + 1} / {ROUNDS} · Total {total}
              </p>

              <h2>Something with {ingredient}</h2>

              {result ? (
                <div role="status">
                  <h3>{result.title}</h3>

                  <p className="off-menu__score">
                    {result.score}
                    <small> / 100</small>
                  </p>

                  {!result.ingredientMatched ? (
                    <p className="off-menu__detail">
                      No similar ingredient found for {result.ingredient}.
                      This guess earns 0 points.
                    </p>
                  ) : 'url' in result ? (
                    <>
                      <p>
                        Wikipedia match:{' '}
                        <a
                          href={result.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {result.article}
                        </a>
                      </p>

                      <p className="off-menu__detail">
                        {Math.round(result.similarity * 100)}% title match ·{' '}
                        {result.dailyViews.toLocaleString()} views/day ·{' '}
                        {result.period}
                      </p>
                    </>
                  ) : (
                    <p className="off-menu__detail">
                      No suitable Wikipedia match — maximum obscurity!
                    </p>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setRound(value => value + 1)
                      setInput('')
                      setError('')
                    }}
                  >
                    {round === ROUNDS - 1
                      ? 'See final score'
                      : 'Next ingredient'}
                  </button>
                </div>
              ) : (
                <form onSubmit={submit}>
                  <label htmlFor="off-menu-recipe">
                    Guess a recipe containing {ingredient}
                  </label>

                  <input
                    id="off-menu-recipe"
                    list="off-menu-recipes"
                    value={input}
                    onChange={event => {
                      setInput(event.target.value)
                      setError('')
                    }}
                    placeholder="Type at least two letters…"
                    autoComplete="off"
                    disabled={busy}
                    required
                    maxLength={200}
                  />

                  <datalist id="off-menu-recipes">
                    {suggestions.map(recipe => (
                      <option key={recipe.id} value={recipe.title} />
                    ))}
                  </datalist>

                  <button
                    type="submit"
                    disabled={busy || !input.trim()}
                  >
                    {busy ? 'Checking Wikipedia…' : 'Serve this recipe'}
                  </button>

                  {busy && (
                    <p role="status">Finding its obscurity score…</p>
                  )}

                  {error && <p role="alert">{error}</p>}
                </form>
              )}
            </>
          )}
        </section>

        <p className="off-menu__detail">
          Rarity is a playful estimate from Wikipedia views and title similarity.
          Higher is rarer. A guess without a matching or similar ingredient earns 0.
        </p>
      </div>
    </main>
  )
}