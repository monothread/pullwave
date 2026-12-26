#include <ctype.h>
#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <windows.h>
#include <shellapi.h>
#define SEPARATOR "\\"
#define CORE_FILENAME "voicevox_core.dll"
#define RUNTIME_PREFIX "voicevox_onnxruntime.dll"
typedef HMODULE LibHandle;
#else
#include <dirent.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#define SEPARATOR "/"
#define CORE_FILENAME "libvoicevox_core.so"
#define RUNTIME_PREFIX "libvoicevox_onnxruntime.so"
typedef void *LibHandle;
#endif

typedef int32_t VoicevoxResultCode;
typedef uint32_t VoicevoxStyleId;
typedef int32_t VoicevoxAccelerationMode;
typedef int32_t VoicevoxOnExistingVoiceModelId;

#define VOICEVOX_RESULT_OK 0

typedef struct OpenJtalkRc OpenJtalkRc;
typedef struct VoicevoxOnnxruntime VoicevoxOnnxruntime;
typedef struct VoicevoxSynthesizer VoicevoxSynthesizer;
typedef struct VoicevoxVoiceModelFile VoicevoxVoiceModelFile;

typedef struct VoicevoxLoadOnnxruntimeOptions {
    const char *filename;
} VoicevoxLoadOnnxruntimeOptions;

typedef struct VoicevoxInitializeOptions {
    VoicevoxAccelerationMode acceleration_mode;
    uint16_t cpu_num_threads;
} VoicevoxInitializeOptions;

typedef struct VoicevoxLoadVoiceModelOptions {
    VoicevoxOnExistingVoiceModelId on_existing;
} VoicevoxLoadVoiceModelOptions;

typedef struct VoicevoxTtsOptions {
    bool enable_interrogative_upspeak;
} VoicevoxTtsOptions;

struct VoicevoxApi {
    VoicevoxLoadOnnxruntimeOptions (*make_default_load_onnxruntime_options)(void);
    VoicevoxInitializeOptions (*make_default_initialize_options)(void);
    VoicevoxLoadVoiceModelOptions (*make_default_load_voice_model_options)(void);
    VoicevoxTtsOptions (*make_default_tts_options)(void);
    VoicevoxResultCode (*onnxruntime_load_once)(VoicevoxLoadOnnxruntimeOptions, const VoicevoxOnnxruntime **);
    VoicevoxResultCode (*open_jtalk_rc_new)(const char *, OpenJtalkRc **);
    void (*open_jtalk_rc_delete)(OpenJtalkRc *);
    VoicevoxResultCode (*synthesizer_new)(const VoicevoxOnnxruntime *, const OpenJtalkRc *, VoicevoxInitializeOptions, VoicevoxSynthesizer **);
    void (*synthesizer_delete)(VoicevoxSynthesizer *);
    VoicevoxResultCode (*voice_model_file_open)(const char *, VoicevoxVoiceModelFile **);
    void (*voice_model_file_delete)(VoicevoxVoiceModelFile *);
    VoicevoxResultCode (*synthesizer_load_voice_model)(const VoicevoxSynthesizer *, const VoicevoxVoiceModelFile *, VoicevoxLoadVoiceModelOptions);
    char *(*synthesizer_create_metas_json)(const VoicevoxSynthesizer *);
    VoicevoxResultCode (*synthesizer_tts)(const VoicevoxSynthesizer *, const char *, VoicevoxStyleId, VoicevoxTtsOptions, uintptr_t *, uint8_t **);
    const char *(*error_result_to_message)(VoicevoxResultCode);
    void (*json_free)(char *);
    void (*wav_free)(uint8_t *);
};

typedef int (*FileVisitor)(const char *name, void *context);

#ifdef _WIN32
static char *to_utf8(const wchar_t *wide) {
    int size = WideCharToMultiByte(CP_UTF8, 0, wide, -1, NULL, 0, NULL, NULL);
    if (size <= 0) {
        return NULL;
    }
    char *text = malloc((size_t)size);
    if (text == NULL) {
        return NULL;
    }
    if (WideCharToMultiByte(CP_UTF8, 0, wide, -1, text, size, NULL, NULL) <= 0) {
        free(text);
        return NULL;
    }
    return text;
}

static wchar_t *to_wide(const char *utf8) {
    int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, NULL, 0);
    if (size <= 0) {
        return NULL;
    }
    wchar_t *text = malloc((size_t)size * sizeof(wchar_t));
    if (text == NULL) {
        return NULL;
    }
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, text, size) <= 0) {
        free(text);
        return NULL;
    }
    return text;
}

static LibHandle load_library(const char *path) {
    wchar_t *wide_path = to_wide(path);
    if (wide_path == NULL) {
        return NULL;
    }
    LibHandle handle = LoadLibraryExW(wide_path, NULL, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
    free(wide_path);
    return handle;
}

static void *load_symbol(LibHandle handle, const char *name) {
    return (void *)GetProcAddress(handle, name);
}

static void close_library(LibHandle handle) {
    if (handle != NULL) {
        FreeLibrary(handle);
    }
}

static int file_exists(const char *path) {
    wchar_t *wide_path = to_wide(path);
    if (wide_path == NULL) {
        return 0;
    }
    DWORD attrs = GetFileAttributesW(wide_path);
    free(wide_path);
    return attrs != INVALID_FILE_ATTRIBUTES && (attrs & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) == 0;
}

static int dir_exists(const char *path) {
    wchar_t *wide_path = to_wide(path);
    if (wide_path == NULL) {
        return 0;
    }
    DWORD attrs = GetFileAttributesW(wide_path);
    free(wide_path);
    return attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0 && (attrs & FILE_ATTRIBUTE_REPARSE_POINT) == 0;
}
#else
static LibHandle load_library(const char *path) {
    return dlopen(path, RTLD_NOW | RTLD_LOCAL);
}

static void *load_symbol(LibHandle handle, const char *name) {
    return dlsym(handle, name);
}

static void close_library(LibHandle handle) {
    if (handle != NULL) {
        dlclose(handle);
    }
}

static int file_exists(const char *path) {
    struct stat st;
    return lstat(path, &st) == 0 && S_ISREG(st.st_mode);
}

static int dir_exists(const char *path) {
    struct stat st;
    return lstat(path, &st) == 0 && S_ISDIR(st.st_mode);
}
#endif

static int load_api(LibHandle handle, struct VoicevoxApi *api) {
#define LOAD_FN(field, symbol)                                  \
    do {                                                        \
        void *ptr = load_symbol(handle, symbol);                \
        if (ptr == NULL) {                                      \
            fprintf(stderr, "missing symbol: %s\n", symbol);    \
            return 1;                                           \
        }                                                       \
        memcpy(&api->field, &ptr, sizeof(ptr));                 \
    } while (0)

    LOAD_FN(make_default_load_onnxruntime_options, "voicevox_make_default_load_onnxruntime_options");
    LOAD_FN(make_default_initialize_options, "voicevox_make_default_initialize_options");
    LOAD_FN(make_default_load_voice_model_options, "voicevox_make_default_load_voice_model_options");
    LOAD_FN(make_default_tts_options, "voicevox_make_default_tts_options");
    LOAD_FN(onnxruntime_load_once, "voicevox_onnxruntime_load_once");
    LOAD_FN(open_jtalk_rc_new, "voicevox_open_jtalk_rc_new");
    LOAD_FN(open_jtalk_rc_delete, "voicevox_open_jtalk_rc_delete");
    LOAD_FN(synthesizer_new, "voicevox_synthesizer_new");
    LOAD_FN(synthesizer_delete, "voicevox_synthesizer_delete");
    LOAD_FN(voice_model_file_open, "voicevox_voice_model_file_open");
    LOAD_FN(voice_model_file_delete, "voicevox_voice_model_file_delete");
    LOAD_FN(synthesizer_load_voice_model, "voicevox_synthesizer_load_voice_model");
    LOAD_FN(synthesizer_create_metas_json, "voicevox_synthesizer_create_metas_json");
    LOAD_FN(synthesizer_tts, "voicevox_synthesizer_tts");
    LOAD_FN(error_result_to_message, "voicevox_error_result_to_message");
    LOAD_FN(json_free, "voicevox_json_free");
    LOAD_FN(wav_free, "voicevox_wav_free");
#undef LOAD_FN
    return 0;
}

static int fail(const struct VoicevoxApi *api, const char *step, VoicevoxResultCode code) {
    fprintf(stderr, "%s: %s\n", step, api->error_result_to_message(code));
    return 1;
}

static int path_join(char *out, size_t size, const char *a, const char *b) {
    int written = snprintf(out, size, "%s" SEPARATOR "%s", a, b);
    return written < 0 || (size_t)written >= size;
}

static int parse_style_id(const char *raw, VoicevoxStyleId *out) {
    if (raw == NULL || !isdigit((unsigned char)raw[0])) {
        return 1;
    }
    errno = 0;
    char *end = NULL;
    unsigned long value = strtoul(raw, &end, 10);
    if (errno != 0 || end == raw || *end != '\0' || value > UINT32_MAX) {
        return 1;
    }
    *out = (VoicevoxStyleId)value;
    return 0;
}

static int for_each_file(const char *dir, FileVisitor visitor, void *context) {
#ifdef _WIN32
    char pattern[4096];
    WIN32_FIND_DATAW found;
    if (path_join(pattern, sizeof pattern, dir, "*")) {
        return -1;
    }
    wchar_t *wide_pattern = to_wide(pattern);
    if (wide_pattern == NULL) {
        return -1;
    }
    HANDLE handle = FindFirstFileW(wide_pattern, &found);
    free(wide_pattern);
    if (handle == INVALID_HANDLE_VALUE) {
        return -1;
    }
    int result = 0;
    do {
        if (wcscmp(found.cFileName, L".") == 0 || wcscmp(found.cFileName, L"..") == 0) {
            continue;
        }
        if ((found.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) {
            continue;
        }
        char *name = to_utf8(found.cFileName);
        if (name == NULL) {
            result = -1;
            break;
        }
        result = visitor(name, context);
        free(name);
    } while (result == 0 && FindNextFileW(handle, &found));
    if (result == 0 && GetLastError() != ERROR_NO_MORE_FILES) {
        result = -1;
    }
    FindClose(handle);
    return result;
#else
    DIR *handle = opendir(dir);
    if (!handle) {
        return -1;
    }
    struct dirent *entry;
    int result = 0;
    while (result == 0) {
        errno = 0;
        entry = readdir(handle);
        if (entry == NULL) {
            if (errno != 0) {
                result = -1;
            }
            break;
        }
        if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) {
            continue;
        }
        char full_path[4096];
        if (path_join(full_path, sizeof full_path, dir, entry->d_name)) {
            fprintf(stderr, "path too long, skipping entry: %s\n", entry->d_name);
            continue;
        }
        struct stat st;
        if (lstat(full_path, &st) != 0 || !S_ISREG(st.st_mode)) {
            continue;
        }
        result = visitor(entry->d_name, context);
    }
    closedir(handle);
    return result;
#endif
}

struct RuntimeSearch {
    const char *dir;
    char *out;
    size_t size;
};

static int match_runtime(const char *name, void *context) {
    struct RuntimeSearch *search = context;
    size_t prefix_len = strlen(RUNTIME_PREFIX);
    if (strncmp(name, RUNTIME_PREFIX, prefix_len) != 0) {
        return 0;
    }
    if (name[prefix_len] != '\0' && name[prefix_len] != '.') {
        return 0;
    }
    if (path_join(search->out, search->size, search->dir, name)) {
        fprintf(stderr, "runtime path too long, skipping: %s\n", name);
        return 0;
    }
    return 1;
}

static int find_core_library(char *out, size_t size, const char *base_dir) {
    if (!path_join(out, size, base_dir, CORE_FILENAME) && file_exists(out)) {
        return 0;
    }
    char sub[4096];
    if (!path_join(sub, sizeof sub, base_dir, "c_api" SEPARATOR "lib") && !path_join(out, size, sub, CORE_FILENAME) && file_exists(out)) {
        return 0;
    }
    return 1;
}

static int find_runtime(char *out, size_t size, const char *base_dir) {
    struct RuntimeSearch search = {base_dir, out, size};
    if (for_each_file(base_dir, match_runtime, &search) == 1) {
        return 0;
    }
    char sub[4096];
    if (!path_join(sub, sizeof sub, base_dir, "onnxruntime" SEPARATOR "lib")) {
        struct RuntimeSearch sub_search = {sub, out, size};
        if (for_each_file(sub, match_runtime, &sub_search) == 1) {
            return 0;
        }
    }
    return 1;
}

static int find_dictionary(char *out, size_t size, const char *base_dir) {
    if (!path_join(out, size, base_dir, "open_jtalk_dic_utf_8-1.11") && dir_exists(out)) {
        return 0;
    }
    if (!path_join(out, size, base_dir, "dict" SEPARATOR "open_jtalk_dic_utf_8-1.11") && dir_exists(out)) {
        return 0;
    }
    return 1;
}

static int find_vvms_dir(char *out, size_t size, const char *base_dir) {
    if (!path_join(out, size, base_dir, "vvms") && dir_exists(out)) {
        return 0;
    }
    if (!path_join(out, size, base_dir, "models" SEPARATOR "vvms") && dir_exists(out)) {
        return 0;
    }
    return 1;
}

struct ModelLoad {
    const struct VoicevoxApi *api;
    const VoicevoxSynthesizer *synthesizer;
    const char *dir;
    int loaded;
};

static int load_model(const char *name, void *context) {
    struct ModelLoad *load = context;
    size_t length = strlen(name);
    if (length < 5 || strcmp(name + length - 4, ".vvm") != 0) {
        return 0;
    }
    char file[4096];
    if (path_join(file, sizeof file, load->dir, name)) {
        fprintf(stderr, "model path too long, skipping: %s\n", name);
        return 0;
    }
    VoicevoxVoiceModelFile *model = NULL;
    VoicevoxResultCode code = load->api->voice_model_file_open(file, &model);
    if (code != VOICEVOX_RESULT_OK) {
        return fail(load->api, "open model", code);
    }
    code = load->api->synthesizer_load_voice_model(load->synthesizer, model, load->api->make_default_load_voice_model_options());
    load->api->voice_model_file_delete(model);
    if (code != VOICEVOX_RESULT_OK) {
        return fail(load->api, "load model", code);
    }
    load->loaded++;
    return 0;
}

static int load_models(const struct VoicevoxApi *api, const VoicevoxSynthesizer *synthesizer, const char *base_dir) {
    char vvms[4096];
    if (find_vvms_dir(vvms, sizeof vvms, base_dir)) {
        fprintf(stderr, "cannot find vvms directory in %s\n", base_dir);
        return 1;
    }
    struct ModelLoad load = {api, synthesizer, vvms, 0};
    int result = for_each_file(vvms, load_model, &load);
    if (result < 0) {
        fprintf(stderr, "cannot open %s\n", vvms);
        return 1;
    }
    if (result != 0) {
        return 1;
    }
    if (load.loaded == 0) {
        fprintf(stderr, "no .vvm voice model in %s\n", vvms);
        return 1;
    }
    return 0;
}

int main(int argc, char **argv) {
    int exit_code = 0;
    LibHandle core_lib = NULL;
    struct VoicevoxApi api;
    memset(&api, 0, sizeof api);
    OpenJtalkRc *open_jtalk = NULL;
    VoicevoxSynthesizer *synthesizer = NULL;
    uint8_t *wav = NULL;
    char *metas = NULL;
    FILE *out = NULL;
#ifdef _WIN32
    char **allocated_argv = NULL;
    int allocated_count = 0;
    int wide_count = 0;
    wchar_t **wide = CommandLineToArgvW(GetCommandLineW(), &wide_count);
    if (wide == NULL || wide_count <= 0) {
        if (wide != NULL) {
            LocalFree(wide);
        }
        fprintf(stderr, "failed to parse command line arguments\n");
        return 1;
    }
    allocated_argv = calloc((size_t)wide_count + 1, sizeof(char *));
    if (allocated_argv == NULL) {
        LocalFree(wide);
        fprintf(stderr, "out of memory while parsing arguments\n");
        return 1;
    }
    for (int index = 0; index < wide_count; index++) {
        allocated_argv[index] = to_utf8(wide[index]);
        if (allocated_argv[index] == NULL) {
            LocalFree(wide);
            fprintf(stderr, "out of memory while converting arguments\n");
            exit_code = 1;
            allocated_count = index;
            goto cleanup;
        }
    }
    LocalFree(wide);
    allocated_argv[wide_count] = NULL;
    allocated_count = wide_count;
    argv = allocated_argv;
    argc = wide_count;
#endif
    int listing = argc == 3 && strcmp(argv[2], "list") == 0;
    if (!listing && argc != 5) {
        fprintf(stderr, "usage: voicevox_say <dir> <style id> <text> <output.wav> | <dir> list\n");
        exit_code = 2;
        goto cleanup;
    }
    VoicevoxStyleId style_id = 0;
    if (!listing && parse_style_id(argv[2], &style_id) != 0) {
        fprintf(stderr, "invalid style id: %s\n", argv[2]);
        exit_code = 2;
        goto cleanup;
    }
    const char *dir = argv[1];
    char core_path[4096], runtime[4096], dictionary[4096];
    if (find_core_library(core_path, sizeof core_path, dir)) {
        fprintf(stderr, "no %s in %s\n", CORE_FILENAME, dir);
        exit_code = 2;
        goto cleanup;
    }
    if (find_runtime(runtime, sizeof runtime, dir)) {
        fprintf(stderr, "no %s* in %s\n", RUNTIME_PREFIX, dir);
        exit_code = 2;
        goto cleanup;
    }
    if (find_dictionary(dictionary, sizeof dictionary, dir)) {
        fprintf(stderr, "no open_jtalk_dic_utf_8-1.11 in %s\n", dir);
        exit_code = 2;
        goto cleanup;
    }

    core_lib = load_library(core_path);
    if (core_lib == NULL) {
        fprintf(stderr, "cannot load %s\n", core_path);
        exit_code = 1;
        goto cleanup;
    }
    if (load_api(core_lib, &api) != 0) {
        exit_code = 1;
        goto cleanup;
    }

    VoicevoxLoadOnnxruntimeOptions ort_options = api.make_default_load_onnxruntime_options();
    ort_options.filename = runtime;
    const VoicevoxOnnxruntime *onnxruntime = NULL;
    VoicevoxResultCode code = api.onnxruntime_load_once(ort_options, &onnxruntime);
    if (code != VOICEVOX_RESULT_OK) {
        exit_code = fail(&api, "onnxruntime", code);
        goto cleanup;
    }

    code = api.open_jtalk_rc_new(dictionary, &open_jtalk);
    if (code != VOICEVOX_RESULT_OK) {
        exit_code = fail(&api, "open_jtalk", code);
        goto cleanup;
    }

    VoicevoxInitializeOptions options = api.make_default_initialize_options();
    code = api.synthesizer_new(onnxruntime, open_jtalk, options, &synthesizer);
    if (code != VOICEVOX_RESULT_OK) {
        exit_code = fail(&api, "synthesizer", code);
        goto cleanup;
    }

    if (load_models(&api, synthesizer, dir)) {
        exit_code = 1;
        goto cleanup;
    }

    if (listing) {
        metas = api.synthesizer_create_metas_json(synthesizer);
        if (metas == NULL) {
            fprintf(stderr, "failed to create voice metadata JSON\n");
            exit_code = 1;
            goto cleanup;
        }
        if (puts(metas) == EOF) {
            fprintf(stderr, "failed to write voice metadata JSON\n");
            exit_code = 1;
            goto cleanup;
        }
        goto cleanup;
    }

    uintptr_t length = 0;
    VoicevoxTtsOptions tts = api.make_default_tts_options();
    code = api.synthesizer_tts(synthesizer, argv[3], style_id, tts, &length, &wav);
    if (code != VOICEVOX_RESULT_OK) {
        exit_code = fail(&api, "tts", code);
        goto cleanup;
    }
    if (wav == NULL || length == 0) {
        fprintf(stderr, "tts returned empty audio buffer\n");
        exit_code = 1;
        goto cleanup;
    }

    int remove_output = 0;
#ifdef _WIN32
    wchar_t *wide_output = to_wide(argv[4]);
    if (wide_output == NULL) {
        fprintf(stderr, "invalid or out-of-memory output path\n");
        exit_code = 1;
        goto cleanup;
    }
    out = _wfopen(wide_output, L"wb");
    if (out != NULL) {
        remove_output = 1;
    }
#else
    int out_fd = open(argv[4], O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600);
    if (out_fd >= 0) {
        remove_output = 1;
        out = fdopen(out_fd, "wb");
        if (out == NULL) {
            close(out_fd);
        }
    }
#endif
    if (out == NULL || fwrite(wav, 1, length, out) != length) {
        fprintf(stderr, "cannot write %s\n", argv[4]);
        exit_code = 1;
        if (out != NULL) {
            fclose(out);
            out = NULL;
        }
        if (remove_output) {
#ifdef _WIN32
            _wremove(wide_output);
#else
            unlink(argv[4]);
#endif
        }
#ifdef _WIN32
        free(wide_output);
#endif
        goto cleanup;
    }
    if (fclose(out) != 0) {
        out = NULL;
        fprintf(stderr, "cannot close %s\n", argv[4]);
        exit_code = 1;
#ifdef _WIN32
        _wremove(wide_output);
        free(wide_output);
#else
        unlink(argv[4]);
#endif
        goto cleanup;
    }
    out = NULL;
#ifdef _WIN32
    free(wide_output);
#endif

cleanup:
    if (out != NULL) {
        fclose(out);
    }
    if (wav != NULL && api.wav_free != NULL) {
        api.wav_free(wav);
    }
    if (metas != NULL && api.json_free != NULL) {
        api.json_free(metas);
    }
    if (synthesizer != NULL && api.synthesizer_delete != NULL) {
        api.synthesizer_delete(synthesizer);
    }
    if (open_jtalk != NULL && api.open_jtalk_rc_delete != NULL) {
        api.open_jtalk_rc_delete(open_jtalk);
    }
    if (core_lib != NULL) {
        close_library(core_lib);
    }
#ifdef _WIN32
    if (allocated_argv != NULL) {
        for (int index = 0; index < allocated_count; index++) {
            free(allocated_argv[index]);
        }
        free(allocated_argv);
    }
#endif
    return exit_code;
}
