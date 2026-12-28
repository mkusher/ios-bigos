/*
 * The small part of GLib that libslirp uses, so that the app does not have to
 * ship GLib. Same behaviour as documented by GLib, except where noted.
 */
#ifndef BIGOS_GLIB_H
#define BIGOS_GLIB_H

#include <assert.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/param.h> /* MIN, MAX */
#include <sys/types.h>

typedef int gboolean;
typedef int gint;
typedef char gchar;
typedef void *gpointer;
typedef int GPid;
typedef gchar **GStrv;

#ifndef FALSE
#define FALSE 0
#define TRUE 1
#endif

#define G_OS_UNIX 1
#define GLIB_CHECK_VERSION(major, minor, micro) 1
#define G_LITTLE_ENDIAN 1234
#define G_BIG_ENDIAN 4321
#define G_BYTE_ORDER G_LITTLE_ENDIAN
_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "little-endian only");
#define GUINT16_FROM_BE(n) __builtin_bswap16(n)
#define GUINT16_TO_BE(n) __builtin_bswap16(n)
#define GUINT32_FROM_BE(n) __builtin_bswap32(n)
#define GUINT32_TO_BE(n) __builtin_bswap32(n)
#define GINT16_FROM_BE(n) ((int16_t)__builtin_bswap16((uint16_t)(n)))
#define GINT16_TO_BE(n) ((int16_t)__builtin_bswap16((uint16_t)(n)))
#define GINT32_FROM_BE(n) ((int32_t)__builtin_bswap32((uint32_t)(n)))
#define GINT32_TO_BE(n) ((int32_t)__builtin_bswap32((uint32_t)(n)))

#define G_N_ELEMENTS(a) (sizeof(a) / sizeof((a)[0]))
#define G_SIZEOF_MEMBER(type, member) sizeof(((type *)0)->member)
#define G_STATIC_ASSERT(e) _Static_assert(e, #e)
#define G_UNLIKELY(e) __builtin_expect(!!(e), 0)
#define G_GNUC_PRINTF(f, a) __attribute__((format(printf, f, a)))

/* Memory. Running out of it aborts, as in GLib. */
void *g_malloc(size_t size);
void *g_malloc0(size_t size);
void *g_realloc(void *p, size_t size);
char *g_strdup(const char *s);
#define g_free free
/* Unlike GLib, without an overflow check: libslirp's counts are small constants or string counts. */
#define g_new(type, n) ((type *)g_malloc(sizeof(type) * (n)))
#define g_new0(type, n) ((type *)g_malloc0(sizeof(type) * (n)))

/* Messages go to the system log. */
void bigos_glib_log(const char *level, const char *format, ...) G_GNUC_PRINTF(2, 3);
_Noreturn void bigos_glib_fatal(const char *file, int line, const char *what);
#define g_debug(...) ((void)0)
#define g_warning(...) bigos_glib_log("warning", __VA_ARGS__)
#define g_critical(...) bigos_glib_log("critical", __VA_ARGS__)
#define g_error(...) (bigos_glib_log("error", __VA_ARGS__), bigos_glib_fatal(__FILE__, __LINE__, "g_error"))
#define g_warning_once(...) do { \
        static bool warned_; \
        if (!warned_) { warned_ = true; g_warning(__VA_ARGS__); } \
    } while (0)
#define g_assert(e) ((e) ? (void)0 : bigos_glib_fatal(__FILE__, __LINE__, #e))
#define g_assert_not_reached() bigos_glib_fatal(__FILE__, __LINE__, "not reached")
#define g_warn_if_fail(e) do { if (!(e)) g_warning("%s:%d: %s", __FILE__, __LINE__, #e); } while (0)
#define g_warn_if_reached() g_warning("%s:%d: reached", __FILE__, __LINE__)
#define g_return_if_fail(e) do { if (!(e)) { g_critical("%s: %s failed", __func__, #e); return; } } while (0)
#define g_return_val_if_fail(e, v) do { if (!(e)) { g_critical("%s: %s failed", __func__, #e); return (v); } } while (0)

/* Strings */
#define g_snprintf snprintf
#define g_vsnprintf vsnprintf
#define g_strlcpy strlcpy
#define g_strerror strerror
#define g_ascii_strcasecmp strcasecmp
#define g_str_has_prefix(s, prefix) (strncmp((s), (prefix), strlen(prefix)) == 0)
#define g_strstr_len(s, length, needle) strnstr((s), (needle), (size_t)(length))
#define g_getenv(name) NULL
unsigned g_strv_length(GStrv strings);
void g_strfreev(char **strings);

typedef struct GString {
    char *str;
    size_t len;
} GString;
GString *g_string_new(const char *initial);
void g_string_append_printf(GString *s, const char *format, ...) G_GNUC_PRINTF(2, 3);
char *g_string_free(GString *s, gboolean free_segment);

typedef struct GDebugKey {
    const char *key;
    unsigned value;
} GDebugKey;
/* Never called: g_getenv finds nothing. */
#define g_parse_debug_string(string, keys, count) ((void)(keys), 0u)

/* Random numbers come from the system, not from a seed. */
typedef struct GRand GRand;
#define g_rand_new() ((GRand *)NULL)
#define g_rand_free(r) ((void)(r))
#define g_rand_int_range(r, begin, end) ((void)(r), (int32_t)((begin) + arc4random_uniform((uint32_t)((end) - (begin)))))

/* iPadOS apps cannot start programs, and guests must never cause one to start: these always fail. */
typedef struct GError {
    const char *message;
} GError;
typedef int GSpawnFlags;
typedef void (*GSpawnChildSetupFunc)(gpointer user_data);
#define G_SPAWN_SEARCH_PATH 0
gboolean g_shell_parse_argv(const char *line, int *argc, char ***argv, GError **error);
gboolean g_spawn_async_with_fds(const char *dir, char **argv, char **envp, GSpawnFlags flags, GSpawnChildSetupFunc setup,
                                gpointer user_data, GPid *pid, int in, int out, int err, GError **error);
#define g_error_free(e) ((void)(e))

#endif
