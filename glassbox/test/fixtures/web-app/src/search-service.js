// Search helper: title hits score above body hits.
export function createSearchService(notes) {
  const index = notes.map((note) => ({
    ...note,
    bodyLower: note.body.toLowerCase(),
    titleLower: note.title.toLowerCase(),
  }));

  return async function search(query) {
    const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    return index
      .map((note) => {
        let score = 0;
        for (const term of terms) {
          if (note.titleLower.includes(term)) score += 3;
          if (note.bodyLower.includes(term)) score += 1;
        }
        return { note, score };
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 20)
      .map(({ note }) => ({ id: note.id, title: note.title, snippet: note.body.slice(0, 80) }));
  };
}
