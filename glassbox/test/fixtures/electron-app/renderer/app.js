// Renderer: the page asks the preload bridge to search notes in the main process.
const form = document.querySelector('#search-form');
const input = document.querySelector('#search-input');
const status = document.querySelector('#search-status');
const results = document.querySelector('#search-results');

async function onSearchSubmit(event) {
  event.preventDefault();
  const query = input.value.trim();
  if (!query) {
    status.textContent = 'Type something to search.';
    return;
  }
  status.textContent = 'Searching…';
  const { items } = await window.vaultApi.searchFiles(query);
  status.textContent = items.length ? `${items.length} note(s) found` : 'No notes matched.';
  results.replaceChildren(...items.map((item) => {
    const li = document.createElement('li');
    li.textContent = `${item.title} — ${item.body}`;
    return li;
  }));
}

form.addEventListener('submit', onSearchSubmit);
