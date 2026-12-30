#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <tlhelp32.h>
#include <wrl.h>

#include <charconv>
#include <cstdio>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace {
using Microsoft::WRL::ComPtr;

struct CloseNativeHandle {
    void operator()(HANDLE handle) const { CloseHandle(handle); }
};
using Handle = std::unique_ptr<void, CloseNativeHandle>;

struct AudioError : std::runtime_error {
    HRESULT code;
    AudioError(HRESULT result, const char* message) : std::runtime_error(message), code(result) {}
};

void check(HRESULT result, const char* operation) {
    if (FAILED(result)) {
        char message[192];
        std::snprintf(message, sizeof(message), "%s failed (0x%08lX)", operation,
                      static_cast<unsigned long>(result));
        throw AudioError(result, message);
    }
}

Handle checkedHandle(HANDLE value, const char* operation) {
    if (!value || value == INVALID_HANDLE_VALUE) {
        check(HRESULT_FROM_WIN32(GetLastError()), operation);
        throw std::runtime_error(operation);
    }
    return Handle(value);
}

template<typename T>
T decimal(std::string_view input) {
    T value = 0;
    const auto end = input.data() + input.size();
    const auto parsed = std::from_chars(input.data(), end, value);
    if (parsed.ec != std::errc{} || parsed.ptr != end || !value)
        throw std::runtime_error("Expected a positive decimal PID or HWND");
    return value;
}

using Parents = std::unordered_map<DWORD, DWORD>;

Parents processParents() {
    auto snapshot = checkedHandle(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0), "Process snapshot");
    PROCESSENTRY32W entry{};
    entry.dwSize = sizeof(entry);
    if (!Process32FirstW(snapshot.get(), &entry))
        check(HRESULT_FROM_WIN32(GetLastError()), "Read process snapshot");
    Parents parents;
    do {
        parents.emplace(entry.th32ProcessID, entry.th32ParentProcessID);
    } while (Process32NextW(snapshot.get(), &entry));
    const auto error = GetLastError();
    if (error != ERROR_NO_MORE_FILES) check(HRESULT_FROM_WIN32(error), "Read process snapshot");
    return parents;
}

ULONGLONG creationTime(DWORD pid) {
    Handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
    FILETIME creation, exit, kernel, user;
    if (!process || !GetProcessTimes(process.get(), &creation, &exit, &kernel, &user)) return 0;
    return (static_cast<ULONGLONG>(creation.dwHighDateTime) << 32) | creation.dwLowDateTime;
}

bool inTree(const Parents& parents, DWORD process, DWORD root) {
    // Windows retains the original parent ID after its process exits. A newer
    // occupant of that ID cannot be the parent. Protected ancestors may hide
    // their timestamps, so also stop if the snapshot's chain repeats.
    std::unordered_set<DWORD> seen;
    auto childTime = creationTime(process);
    while (process && seen.insert(process).second) {
        if (process == root) return true;
        auto it = parents.find(process);
        if (it == parents.end()) return false;
        process = it->second;
        const auto parentTime = creationTime(process);
        if (parentTime && childTime && parentTime > childTime) return false;
        childTime = parentTime;
    }
    return false;
}

struct Source {
    HWND window{};
    DWORD thread{};
    DWORD target{};
    Handle ownerProcess, windowProcess;

    bool live() const {
        if (WaitForSingleObject(ownerProcess.get(), 0) != WAIT_TIMEOUT) return false;
        if (!window) return true;
        DWORD pid = 0;
        return WaitForSingleObject(windowProcess.get(), 0) == WAIT_TIMEOUT &&
               GetWindowThreadProcessId(window, &pid) == thread && pid == target;
    }
};

Source selectSource(HWND window, DWORD owner) {
    Source source;
    source.window = window;
    source.target = owner;
    // Keep the process objects open across activation and streaming to pin their identities.
    source.ownerProcess = checkedHandle(OpenProcess(SYNCHRONIZE, FALSE, owner), "Open caller process");
    if (window) {
        source.thread = GetWindowThreadProcessId(window, &source.target);
        if (!source.thread || !source.target) throw std::runtime_error("Selected window no longer exists");
        source.windowProcess = checkedHandle(OpenProcess(SYNCHRONIZE, FALSE, source.target), "Open window process");
    }
    const auto parents = processParents();
    const auto helper = parents.find(GetCurrentProcessId());
    if (helper == parents.end() || helper->second != owner)
        throw std::runtime_error("Caller PID must identify the parent that launched ShareAudio");
    if (window) {
        if (!parents.count(source.target)) throw std::runtime_error("Selected process no longer exists");
        // Including an ancestor's audio would also include the call.
        if (inTree(parents, source.target, owner) || inTree(parents, owner, source.target))
            throw std::runtime_error("Selected window overlaps the caller's audio process tree");
    }
    if (!source.live()) throw std::runtime_error("Capture source changed");
    return source;
}

class Activation final : public Microsoft::WRL::RuntimeClass<
    Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>,
    IActivateAudioInterfaceCompletionHandler, Microsoft::WRL::FtmBase> {
public:
    Handle done;
    HRESULT result = E_PENDING;
    ComPtr<IAudioClient> client;

    STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation* operation) override {
        HRESULT activated = E_UNEXPECTED;
        ComPtr<IUnknown> object;
        result = operation->GetActivateResult(&activated, &object);
        if (SUCCEEDED(result)) result = activated;
        if (SUCCEEDED(result)) result = object ? object.As(&client) : E_POINTER;
        SetEvent(done.get());
        return S_OK;
    }
};

ComPtr<IAudioClient> activate(const Source& source) {
    AUDIOCLIENT_ACTIVATION_PARAMS selection{};
    selection.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    selection.ProcessLoopbackParams.TargetProcessId = source.target;
    selection.ProcessLoopbackParams.ProcessLoopbackMode = source.window
        ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;
    PROPVARIANT parameters{};
    parameters.vt = VT_BLOB;
    parameters.blob = {sizeof(selection), reinterpret_cast<BYTE*>(&selection)};

    auto completion = Microsoft::WRL::Make<Activation>();
    if (!completion) throw std::bad_alloc();
    completion->done = checkedHandle(CreateEventW(nullptr, FALSE, FALSE, nullptr), "Create activation event");
    ComPtr<IActivateAudioInterfaceAsyncOperation> operation;
    check(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient),
                                      &parameters, completion.Get(), &operation), "Activate process loopback");
    if (WaitForSingleObject(completion->done.get(), 10000) != WAIT_OBJECT_0)
        throw std::runtime_error("Process loopback activation timed out");
    check(completion->result, "Process loopback activation");
    return completion->client;
}

constexpr WORD channels = 2;
constexpr DWORD sampleRate = 48000;
constexpr WORD bytesPerFrame = channels * sizeof(short);

void capture(const Source& source) {
    const HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
    if (!output || output == INVALID_HANDLE_VALUE) throw std::runtime_error("Missing PCM output");
    auto samplesReady = checkedHandle(CreateEventW(nullptr, FALSE, FALSE, nullptr), "Create samples event");
    auto client = activate(source);
    WAVEFORMATEX format{WAVE_FORMAT_PCM, channels, sampleRate, sampleRate * bytesPerFrame, bytesPerFrame, 16, 0};
    check(client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK |
          AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, 0, 0, &format, nullptr),
          "Initialize 48 kHz stereo loopback");
    ComPtr<IAudioCaptureClient> stream;
    check(client->GetService(IID_PPV_ARGS(&stream)), "Open capture stream");
    check(client->SetEventHandle(samplesReady.get()), "Set samples event");
    if (!source.live()) throw std::runtime_error("Capture source changed during activation");
    check(client->Start(), "Start capture");
    std::fputs("READY\n", stderr);
    std::fflush(stderr);

    std::vector<BYTE> packet;
    while (source.live()) {
        const DWORD wait = WaitForSingleObject(samplesReady.get(), 250);
        // Invalidated audio clients can stop signaling the event. A nonblocking
        // read distinguishes a quiet source from a lost capture device.
        if (wait != WAIT_TIMEOUT && wait != WAIT_OBJECT_0) throw std::runtime_error("Capture event wait failed");
        while (source.live()) {
            BYTE* data = nullptr;
            UINT32 frames = 0;
            DWORD flags = 0;
            const auto result = stream->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
            if (result == AUDCLNT_S_BUFFER_EMPTY) break;
            check(result, "Read capture packet");
            const DWORD bytes = frames * bytesPerFrame;
            packet.resize(bytes);
            if (bytes) {
                if (flags & AUDCLNT_BUFFERFLAGS_SILENT) std::memset(packet.data(), 0, bytes);
                else std::memcpy(packet.data(), data, bytes);
            }
            check(stream->ReleaseBuffer(frames), "Release capture packet");
            for (DWORD offset = 0; offset < bytes;) {
                DWORD written = 0;
                if (!WriteFile(output, packet.data() + offset, bytes - offset, &written, nullptr)) {
                    const auto error = GetLastError();
                    if (error == ERROR_BROKEN_PIPE || error == ERROR_NO_DATA) return;
                    check(HRESULT_FROM_WIN32(error), "Write PCM");
                }
                if (!written) throw std::runtime_error("PCM output stalled");
                offset += written;
            }
        }
    }
    check(client->Stop(), "Stop capture");
}
}

int main(int argc, char** argv) {
    try {
        HWND window = nullptr;
        if (argc == 4 && std::string_view(argv[1]) == "window") {
            window = reinterpret_cast<HWND>(decimal<UINT_PTR>(argv[2]));
        } else if (argc != 3 || std::string_view(argv[1]) != "display") {
            throw std::runtime_error("Usage: ShareAudio.exe window <HWND> <caller PID> | display <caller PID>");
        }
        auto source = selectSource(window, decimal<DWORD>(argv[argc - 1]));
        check(CoInitializeEx(nullptr, COINIT_MULTITHREADED), "Initialize COM");
        // Preserve the exact window/process handles across an audio-device reset.
        // Never widen the grant or resolve the window to a different process.
        for (unsigned attempt = 0; source.live(); ++attempt) {
            try {
                capture(source);
                break;
            } catch (const AudioError& error) {
                if (attempt >= 3 || (error.code != AUDCLNT_E_DEVICE_INVALIDATED &&
                    error.code != AUDCLNT_E_RESOURCES_INVALIDATED && error.code != AUDCLNT_E_SERVICE_NOT_RUNNING))
                    throw;
                Sleep(250u << attempt);
            }
        }
        CoUninitialize();
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "%s\n", e.what());
        return 1;
    }
}
