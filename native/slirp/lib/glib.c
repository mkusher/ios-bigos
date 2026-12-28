#include <glib.h>
#include <os/log.h>
#include <stdio.h>

void *g_malloc(size_t size)
{
    void *p;

    if (size == 0) {
        return NULL;
    }
    p = malloc(size);
    if (!p) {
        abort();
    }
    return p;
}

void *g_malloc0(size_t size)
{
    void *p = g_malloc(size);

    return p ? memset(p, 0, size) : NULL;
}

void *g_realloc(void *p, size_t size)
{
    if (size == 0) {
        free(p);
        return NULL;
    }
    p = realloc(p, size);
    if (!p) {
        abort();
    }
    return p;
}

char *g_strdup(const char *s)
{
    return s ? strcpy(g_malloc(strlen(s) + 1), s) : NULL;
}

void bigos_glib_log(const char *level, const char *format, ...)
{
    char message[512];
    va_list args;

    va_start(args, format);
    vsnprintf(message, sizeof(message), format, args);
    va_end(args);
    os_log_error(OS_LOG_DEFAULT, "libslirp %{public}s: %{public}s", level, message);
}

void bigos_glib_fatal(const char *file, int line, const char *what)
{
    bigos_glib_log("fatal", "%s:%d: %s", file, line, what);
    abort();
}

unsigned g_strv_length(GStrv strings)
{
    unsigned n = 0;

    while (strings[n]) {
        n++;
    }
    return n;
}

void g_strfreev(char **strings)
{
    if (strings) {
        for (char **s = strings; *s; s++) {
            free(*s);
        }
        free(strings);
    }
}

GString *g_string_new(const char *initial)
{
    GString *s = g_malloc(sizeof(*s));

    s->str = g_strdup(initial ? initial : "");
    s->len = strlen(s->str);
    return s;
}

void g_string_append_printf(GString *s, const char *format, ...)
{
    va_list args;
    int more;

    va_start(args, format);
    more = vsnprintf(NULL, 0, format, args);
    va_end(args);
    if (more <= 0) {
        return;
    }
    s->str = g_realloc(s->str, s->len + (size_t)more + 1);
    va_start(args, format);
    vsnprintf(s->str + s->len, (size_t)more + 1, format, args);
    va_end(args);
    s->len += (size_t)more;
}

char *g_string_free(GString *s, gboolean free_segment)
{
    char *str = s->str;

    if (free_segment) {
        free(str);
        str = NULL;
    }
    free(s);
    return str;
}

static GError unsupported = { "programs cannot be started" };

gboolean g_shell_parse_argv(const char *line, int *argc, char ***argv, GError **error)
{
    (void)line;
    *argc = 0;
    *argv = NULL;
    *error = &unsupported;
    return FALSE;
}

gboolean g_spawn_async_with_fds(const char *dir, char **argv, char **envp, GSpawnFlags flags, GSpawnChildSetupFunc setup,
                                gpointer user_data, GPid *pid, int in, int out, int err, GError **error)
{
    (void)dir; (void)argv; (void)envp; (void)flags; (void)setup;
    (void)user_data; (void)pid; (void)in; (void)out; (void)err;
    *error = &unsupported;
    return FALSE;
}
