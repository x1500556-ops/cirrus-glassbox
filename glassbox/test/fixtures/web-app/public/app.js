// Front-end search: read the query, call the API, render the matching notes.
const form = document.querySelector('#search-form');
const input = document.querySelector('#search-input');
const status = document.querySelector('#search-status');
const results = document.querySelector('#search-results');

async function handleSearch(event) {
  event.preventDefault();
  const query = input.value.trim();
  if (!query) {
    status.textContent = 'Type a word to search.';
    results.replaceChildren();
    return;
  }
  status.textContent = 'Searching…';
  try {
    const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    if (!response.ok) throw new Error(`Search failed with HTTP ${response.status}`);
    const { items } = await response.json();
    status.textContent = items.length ? `${items.length} note(s) found` : 'No notes matched that search.';
    results.replaceChildren(...items.map(renderResult));
  } catch (error) {
    console.error('Search failed', error);
    status.textContent = 'Search is unavailable right now.';
  }
}

function renderResult(item) {
  const li = document.createElement('li');
  const title = document.createElement('strong');
  title.textContent = item.title;
  const snippet = document.createElement('p');
  snippet.textContent = item.snippet;
  li.append(title, snippet);
  return li;
}

form.addEventListener('submit', handleSearch);
