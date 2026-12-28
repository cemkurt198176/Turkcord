#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Media.Control.h>
#include <winrt/Windows.Data.Json.h>
#include <chrono>
#include <iostream>
#include <string>

using namespace winrt;
using namespace Windows::Media::Control;
using Windows::Data::Json::JsonObject;
using Windows::Data::Json::JsonValue;

// The Windows session manager is read-only here. Ignore all other apps before
// asking for any media metadata. Even two matching sessions are ambiguous.
std::string readTimeline(const GlobalSystemMediaTransportControlsSessionManager& manager) {
    GlobalSystemMediaTransportControlsSession own{nullptr};
    for (const auto& session : manager.GetSessions()) {
        const auto id = session.SourceAppUserModelId();
        if (id != L"Turkcord.Desktop" && id != L"Turkcord.WolfJam") continue;
        if (own) return "null";
        own = session;
    }
    if (!own) return "null";
    const auto timeline = own.GetTimelineProperties();
    const auto playback = own.GetPlaybackInfo();
    const auto properties = own.TryGetMediaPropertiesAsync().get();
    const auto state = playback.PlaybackStatus();
    using State = GlobalSystemMediaTransportControlsSessionPlaybackStatus;
    const auto mode = state == State::Playing ? L"playing" :
                      state == State::Paused ? L"paused" :
                      state == State::Stopped ? L"stopped" : L"unknown";
    const auto rate = playback.PlaybackRate();
    const auto updated = winrt::clock::to_sys(timeline.LastUpdatedTime()).time_since_epoch();
    JsonObject result;
    result.SetNamedValue(L"title",JsonValue::CreateStringValue(properties.Title()));
    result.SetNamedValue(L"mode",JsonValue::CreateStringValue(mode));
    result.SetNamedValue(L"seconds",JsonValue::CreateNumberValue(std::chrono::duration<double>(timeline.Position()).count()));
    result.SetNamedValue(L"duration",JsonValue::CreateNumberValue(std::chrono::duration<double>(timeline.EndTime()).count()));
    result.SetNamedValue(L"updated",JsonValue::CreateNumberValue(static_cast<double>(std::chrono::duration_cast<std::chrono::milliseconds>(updated).count())));
    result.SetNamedValue(L"rate",JsonValue::CreateNumberValue(rate ? rate.Value() : 0));
    return to_string(result.Stringify());
}

int main() {
    try {
        init_apartment(apartment_type::multi_threaded);
        const auto manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync().get();
        for (std::string command; std::getline(std::cin,command) && command=="sample";) {
            try { std::cout << readTimeline(manager) << std::endl; }
            catch (const winrt::hresult_error&) { std::cout << "null" << std::endl; }
        }
        return 0;
    } catch (const winrt::hresult_error&) { return 1; }
}
