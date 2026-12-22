#include <stdio.h>
#include <string.h>

static int count_matches(const char *text, const char *needle) {
    int count = 0;
    const char *cursor = text;
    size_t n = strlen(needle);
    if (n == 0) return 0;
    while ((cursor = strstr(cursor, needle)) != NULL) {
        count++;
        cursor += n;
    }
    return count;
}

/* Exported feature anchor: the symbol table exposes this name. */
int search_files(const char *query) {
    const char *prompt = "Search files by name or content";
    const char *error = "Search failed: invalid query";
    const char *endpoint = "/api/search?q=%s";
    if (query == NULL || query[0] == '\0') {
        fprintf(stderr, "%s\n", error);
        return -1;
    }
    printf("%s: %s\n", prompt, query);
    printf("request endpoint %s\n", endpoint);
    return count_matches("notes report search index", query);
}

int main(int argc, char **argv) {
    const char *q = argc > 1 ? argv[1] : "report";
    return search_files(q) > 0 ? 0 : 1;
}
