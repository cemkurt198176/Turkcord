// Monitor capture for an already-authorized Turkcord display share. The
// exclusion list belongs to this WGC session only. No desktop pixels use IPC.
#define NOMINMAX
#include <windows.h>
#include <tlhelp32.h>
#include <d3d11.h>
#include <dxgi1_3.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <winrt/Windows.UI.h>
#include <array>
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace winrt;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;
using winrt::Windows::UI::WindowId;
using namespace std::chrono_literals;

// Windows SDK 10.0.26100.9457 Windows.Graphics.Capture.idl, UniversalApiContract
// v19. Older SDKs can build this helper; the capability is queried at runtime.
struct __declspec(uuid("BB91F61B-218A-587D-8580-2701A74C0525")) DisplayExclusion : ::IInspectable {
    virtual HRESULT STDMETHODCALLTYPE SetWindowExclusionList(void* list, uint64_t* iteration) = 0;
    virtual HRESULT STDMETHODCALLTYPE GetWindowExclusionList(void** list) = 0;
};
struct __declspec(uuid("71616DC8-FEA5-5741-A3D8-591ACC39A9EE")) FrameVersion : ::IInspectable {
    virtual HRESULT STDMETHODCALLTYPE get_ConfigurationIteration(uint64_t* iteration) = 0;
};

static DWORD launcher() {
    handle snapshot{CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0)};
    PROCESSENTRY32W entry{sizeof(entry)};
    if(snapshot && Process32FirstW(snapshot.get(),&entry)) do {
        if(entry.th32ProcessID==GetCurrentProcessId()) return entry.th32ParentProcessID;
    } while(Process32NextW(snapshot.get(),&entry));
    throw hresult_error(E_ACCESSDENIED);
}

static uint64_t exclude(GraphicsCaptureSession const& session, std::vector<uint64_t> const& handles, DWORD owner) {
    if(handles.empty() || handles.size()>128) throw hresult_invalid_argument();
    auto ids=single_threaded_vector<WindowId>();
    for(auto raw:handles) {
        DWORD pid=0;
        if(!GetWindowThreadProcessId(reinterpret_cast<HWND>(raw),&pid) || pid!=owner) {
            // A detached brush chip can disappear between the IPC update and
            // this call. The first HWND is the required, stable source palette.
            if(raw==handles.front())throw hresult_error(E_ACCESSDENIED);
            continue;
        }
        ids.Append(WindowId{raw});
    }
    auto list=ids.as<winrt::Windows::Foundation::Collections::IIterable<WindowId>>();
    uint64_t iteration=0;
    auto filter=session.as<DisplayExclusion>();
    check_hresult(filter->SetWindowExclusionList(get_abi(list),&iteration));
    winrt::Windows::Foundation::Collections::IVectorView<WindowId> applied{nullptr};
    check_hresult(filter->GetWindowExclusionList(put_abi(applied)));
    for(auto id:ids) {
        uint32_t index;
        if(!applied.IndexOf(id,index)) {
            if(id.Value!=handles.front()&&!IsWindow(reinterpret_cast<HWND>(id.Value)))continue;
            throw hresult_error(E_FAIL);
        }
    }
    return iteration;
}

struct Gpu {
    com_ptr<ID3D11Device> device;
    com_ptr<ID3D11DeviceContext> context;
    IDirect3DDevice projected{nullptr};
    com_ptr<IDXGIDevice2> dxgiDevice;
    handle copied{CreateEventW(nullptr,FALSE,FALSE,nullptr)};
    explicit Gpu(HMONITOR monitor) {
        com_ptr<IDXGIFactory1> factory;
        check_hresult(CreateDXGIFactory1(__uuidof(IDXGIFactory1),factory.put_void()));
        com_ptr<IDXGIAdapter1> adapter, selected;
        for(UINT i=0;!selected && factory->EnumAdapters1(i,adapter.put())==S_OK;++i) {
            com_ptr<IDXGIOutput> out;
            for(UINT j=0;adapter->EnumOutputs(j,out.put())==S_OK;++j) {
                DXGI_OUTPUT_DESC d{};
                if(SUCCEEDED(out->GetDesc(&d)) && d.Monitor==monitor) {selected=adapter;break;}
                out=nullptr;
            }
            adapter=nullptr;
        }
        check_hresult(D3D11CreateDevice(selected.get(),selected?D3D_DRIVER_TYPE_UNKNOWN:D3D_DRIVER_TYPE_HARDWARE,
            nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,nullptr,0,D3D11_SDK_VERSION,device.put(),nullptr,context.put()));
        check_hresult(CreateDirect3D11DeviceFromDXGIDevice(device.as<IDXGIDevice>().get(),
            reinterpret_cast<::IInspectable**>(put_abi(projected))));
        dxgiDevice=device.as<IDXGIDevice2>();
    }
    void finishCopy() {
        check_hresult(dxgiDevice->EnqueueSetEvent(copied.get()));
        context->Flush();
        if(WaitForSingleObject(copied.get(),1500)!=WAIT_OBJECT_0) throw hresult_error(DXGI_ERROR_DEVICE_HUNG);
    }
};

// Three slots bound GPU memory and IPC. Never reuse a slot until Electron and
// Chromium have released every reference. NT handles sent to Electron live in
// its process and are closed by the helper when the slot is destroyed.
struct Slot {
    HANDLE parent=nullptr, remote=nullptr;
    unsigned width=0,height=0;
    uint64_t serial=0;
    com_ptr<ID3D11Texture2D> texture;
    void reset() {
        if(remote) {
            DuplicateHandle(parent,remote,nullptr,nullptr,0,FALSE,DUPLICATE_CLOSE_SOURCE);
            remote=nullptr;
        }
        texture=nullptr;width=height=0;
    }
    ~Slot(){ reset(); }
    void ensure(Gpu const& gpu, HANDLE process, unsigned w, unsigned h) {
        if(width==w && height==h) return;
        reset(); parent=process;
        D3D11_TEXTURE2D_DESC d{};
        d.Width=w;d.Height=h;d.MipLevels=1;d.ArraySize=1;d.Format=DXGI_FORMAT_B8G8R8A8_UNORM;
        d.SampleDesc.Count=1;d.Usage=D3D11_USAGE_DEFAULT;
        d.BindFlags=D3D11_BIND_SHADER_RESOURCE|D3D11_BIND_RENDER_TARGET;
        d.MiscFlags=D3D11_RESOURCE_MISC_SHARED|D3D11_RESOURCE_MISC_SHARED_NTHANDLE;
        check_hresult(gpu.device->CreateTexture2D(&d,nullptr,texture.put()));
        handle local;
        check_hresult(texture.as<IDXGIResource1>()->CreateSharedHandle(nullptr,DXGI_SHARED_RESOURCE_READ|DXGI_SHARED_RESOURCE_WRITE,nullptr,local.put()));
        check_bool(DuplicateHandle(GetCurrentProcess(),local.get(),parent,&remote,0,FALSE,DUPLICATE_SAME_ACCESS));
        width=w;height=h;
    }
};

static std::vector<uint64_t> readIds(std::istream& in) {
    std::vector<uint64_t> result;
    uint64_t id;
    while(in>>id) result.push_back(id);
    return result;
}

static int capture(int argc, char** argv) {
    const bool probe=argc==2 && std::string(argv[1])=="--probe";
    const bool fixture=argc==3 && std::string(argv[1])=="--window-fixture";
    if(!probe && !fixture && argc<5) return 2;
    const DWORD parentPid=launcher();
    handle parent{OpenProcess(PROCESS_DUP_HANDLE|SYNCHRONIZE,FALSE,parentPid)};
    check_bool(parent.get()!=nullptr);
    const POINT point{probe||fixture?0:std::stoi(argv[1]),probe||fixture?0:std::stoi(argv[2])};
    const int fps=probe||fixture?30:std::clamp(std::stoi(argv[3]),1,120);
    const auto monitor=MonitorFromPoint(point,MONITOR_DEFAULTTONULL);
    if(!monitor) throw hresult_invalid_argument();
    const HWND fixtureHwnd=fixture?reinterpret_cast<HWND>(std::stoull(argv[2])):nullptr;
    Gpu gpu{monitor};
    auto pixelFormat=DirectXPixelFormat::B8G8R8A8UIntNormalized;
    GraphicsCaptureItem item{nullptr};
    Direct3D11CaptureFramePool pool{nullptr};
    GraphicsCaptureSession session{nullptr};
    winrt::Windows::Graphics::SizeInt32 size{64,48};
    std::vector<uint64_t> ids;
    uint64_t config=0;
    auto arrived=std::make_shared<handle>(CreateEventW(nullptr,FALSE,FALSE,nullptr));
    auto ended=std::make_shared<handle>(CreateEventW(nullptr,TRUE,FALSE,nullptr));
    const auto period=std::chrono::microseconds(1000000/fps);
    {
        auto interop=winrt::get_activation_factory<GraphicsCaptureItem,IGraphicsCaptureItemInterop>();
        if(fixture) {
            // Only a test-owned window can be the source in fixture mode.
            DWORD owner=0;
            if(!GetWindowThreadProcessId(fixtureHwnd,&owner)||owner!=parentPid) throw hresult_error(E_ACCESSDENIED);
            check_hresult(interop->CreateForWindow(fixtureHwnd,guid_of<GraphicsCaptureItem>(),put_abi(item)));
        }else check_hresult(interop->CreateForMonitor(monitor,guid_of<GraphicsCaptureItem>(),put_abi(item)));
        size=item.Size();
        pool=Direct3D11CaptureFramePool::CreateFreeThreaded(gpu.projected,pixelFormat,2,size);
        session=pool.CreateCaptureSession(item);
        if(probe) {
            // Probe the OS contract without starting capture or reading pixels.
            HWND fixture=CreateWindowExW(WS_EX_TOOLWINDOW,L"STATIC",L"",WS_POPUP,0,0,4,4,nullptr,nullptr,GetModuleHandleW(nullptr),nullptr);
            check_bool(fixture!=nullptr);
            exclude(session,{reinterpret_cast<uint64_t>(fixture)},GetCurrentProcessId());
            DestroyWindow(fixture);
            std::puts("Exclusion API accepted the test window; capture was never started.");return 0;
        }
        if(!fixture) {
            for(int i=4;i<argc;++i) ids.push_back(std::stoull(argv[i]));
            config=exclude(session,ids,parentPid);
        }
        session.MinUpdateInterval(period);
        pool.FrameArrived([arrived](auto&&,auto&&){SetEvent(arrived->get());});
        // Ended captures must be retired; a changed monitor selection never
        // implicitly selects another screen.
        item.Closed([ended](auto&&,auto&&){SetEvent(ended->get());});
        session.StartCapture();
    }

    std::array<Slot,3> slots;
    uint64_t sequence=0,request=0;
    std::string input;
    const auto pipe=GetStdHandle(STD_INPUT_HANDLE);
    bool running=true;
    auto verifySource=std::chrono::steady_clock::now();
    while(running && WaitForSingleObject(parent.get(),0)==WAIT_TIMEOUT) {
        if(std::chrono::steady_clock::now()>=verifySource){
            MONITORINFO info{sizeof(info)};
            if(fixtureHwnd ? !IsWindow(fixtureHwnd) : !GetMonitorInfoW(monitor,&info))break;
            verifySource=std::chrono::steady_clock::now()+500ms;
        }
        DWORD available=0;
        if(!PeekNamedPipe(pipe,nullptr,0,nullptr,&available,nullptr)) break;
        if(available) {
            char chunk[1024];DWORD count=0;
            if(!ReadFile(pipe,chunk,(std::min)(available,static_cast<DWORD>(sizeof(chunk))),&count,nullptr)) break;
            input.append(chunk,count);
            if(input.size()>32768) throw hresult_invalid_argument();
            size_t end;
            while((end=input.find('\n'))!=std::string::npos) {
                std::istringstream line{input.substr(0,end)};input.erase(0,end+1);
                std::string cmd;line>>cmd;
                if(cmd=="stop"){running=false;break;}
                size_t index;uint64_t serial;
                if(cmd=="free" && line>>index>>serial && index<slots.size() && slots[index].serial==serial)
                    slots[index].serial=0;
                if(cmd=="exclude" && line>>request && session) config=exclude(session,readIds(line),parentPid);
                int rate;
                if(cmd=="fps" && line>>rate) session.MinUpdateInterval(std::chrono::microseconds(1000000/std::clamp(rate,1,120)));
            }
            if(!running) break;
        }
        if(WaitForSingleObject(ended->get(),0)==WAIT_OBJECT_0) break;
        if(WaitForSingleObject(arrived->get(),12)!=WAIT_OBJECT_0) continue;
        auto now=std::chrono::steady_clock::now();
        auto frame=pool.TryGetNextFrame();
        {
            if(!frame) continue;
            uint64_t version=0;check_hresult(frame.as<FrameVersion>()->get_ConfigurationIteration(&version));
            if(version<config)continue;
            const auto next=frame.ContentSize();
            if(next.Width<=0 || next.Height<=0)continue;
            if(next.Width!=size.Width || next.Height!=size.Height) {
                frame.Close();size=next;pool.Recreate(gpu.projected,pixelFormat,2,size);continue;
            }
        }
        auto pos=std::find_if(slots.begin(),slots.end(),[](auto const& slot){return !slot.serial;});
        if(pos==slots.end())continue;
        pos->ensure(gpu,parent.get(),size.Width,size.Height);
        auto dxgi=frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
        com_ptr<ID3D11Texture2D> src;
        check_hresult(dxgi->GetInterface(__uuidof(ID3D11Texture2D),src.put_void()));
        gpu.context->CopyResource(pos->texture.get(),src.get());
        gpu.finishCopy();
        pos->serial=++sequence;
        const auto stamp=std::chrono::duration_cast<std::chrono::microseconds>(now.time_since_epoch()).count();
        std::cout<<"frame "<<(pos-slots.begin())<<" "<<sequence<<" "<<reinterpret_cast<uint64_t>(pos->remote)
                 <<" "<<pos->width<<" "<<pos->height<<" "<<stamp<<" "<<request<<std::endl;
    }
    if(session)session.Close();
    if(pool)pool.Close();
    return 0;
}

int main(int argc,char** argv) {
    try {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        winrt::init_apartment();
        return capture(argc,argv);
    } catch(hresult_error const& e) {std::fprintf(stderr,"Filtered display capture: 0x%08lx\n",(unsigned long)e.code().value);}
      catch(std::exception const&){std::fputs("Invalid capture request\n",stderr);}
    return 1;
}
