// テスト用の偽 JV-Link。FAKE_JV フォルダの 32 または 64 の下にある「要求キー.bin」を返す。
//   code.txt があれば、その数字を JVRTOpen の戻り値にする(利用キー未設定 -303 など)。
//   crash.txt に JVGets か JVRead とあれば、その関数は落ちる。
//   form.txt があれば、JVRead は文字に直さずに返す。1 なら 1 バイトを 1 文字に、2 なら 2 バイトを 1 文字に詰める。
//   一度返したデータは cache に残し、JVFiledelete で消されるまで同じものを返す(古いオッズの使い回しを再現)。
// JVOpen は「種別_期間」フォルダの *.jvd を名前の順に返す。
//   ダウンロードが終わる前(JVStatus がファイル数になる前)に読むと -503 になる。
//   中身が BROKEN のファイルを読むと -402 になる。JVFiledelete で消されたら、「名前.good」が正しいファイルになる(取り直しを再現)。
#include <windows.h>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>
#include "fakejv_h.h"

static HMODULE self;

static std::wstring folder()
{
    wchar_t b[MAX_PATH] = L"";
    GetEnvironmentVariableW(L"FAKE_JV", b, MAX_PATH);
    return std::wstring(b) + (sizeof(void*) == 4 ? L"\\32\\" : L"\\64\\");
}
static std::string readAll(const std::wstring& path)
{
    std::ifstream in(path.c_str(), std::ios::binary);
    std::stringstream s;
    s << in.rdbuf();
    return s.str();
}
static void log(const std::wstring& text)
{
    std::wofstream out((folder() + L"log.txt").c_str(), std::ios::app);
    out << text << L"\n";
}

class Link : public IJVLink
{
    LONG refs;
    ITypeInfo* info;
    bool ready;
    bool open;
    struct File { std::wstring name; std::vector<std::string> records; bool broken; };
    std::vector<File> files;
    size_t fileAt, at;
    long waiting, got; // ダウンロードするファイルの数と、終わった数
    std::wstring stored; // JVOpen で開いたフォルダ

    void add(const std::wstring& name, const std::string& all)
    {
        File f;
        f.name = name;
        f.broken = all == "BROKEN";
        for (size_t from = 0, to; (to = all.find("\r\n", from)) != std::string::npos; from = to + 2) f.records.push_back(all.substr(from, to + 2 - from));
        files.push_back(f);
    }
    void start(long downloads)
    {
        fileAt = at = 0;
        waiting = downloads;
        got = 0;
        open = true;
    }

public:
    Link(ITypeInfo* t) : refs(1), info(t), ready(false), open(false), fileAt(0), at(0), waiting(0), got(0) {}
    virtual ~Link() { info->Release(); }

    STDMETHODIMP QueryInterface(REFIID id, void** out)
    {
        if (id == IID_IUnknown || id == IID_IDispatch || id == IID_IJVLink) { *out = static_cast<IJVLink*>(this); AddRef(); return S_OK; }
        *out = NULL;
        return E_NOINTERFACE;
    }
    STDMETHODIMP_(ULONG) AddRef() { return InterlockedIncrement(&refs); }
    STDMETHODIMP_(ULONG) Release() { LONG n = InterlockedDecrement(&refs); if (!n) delete this; return n; }

    STDMETHODIMP GetTypeInfoCount(UINT* n) { *n = 1; return S_OK; }
    STDMETHODIMP GetTypeInfo(UINT, LCID, ITypeInfo** out) { info->AddRef(); *out = info; return S_OK; }
    STDMETHODIMP GetIDsOfNames(REFIID, LPOLESTR* names, UINT n, LCID, DISPID* ids) { return info->GetIDsOfNames(names, n, ids); }
    STDMETHODIMP Invoke(DISPID id, REFIID, LCID, WORD flags, DISPPARAMS* p, VARIANT* r, EXCEPINFO* e, UINT* a)
    {
        return info->Invoke(static_cast<IJVLink*>(this), id, flags, p, r, e, a);
    }

    STDMETHODIMP JVInit(BSTR sid, long* result)
    {
        ready = std::wstring(sid) == L"UNKNOWN";
        *result = ready ? 0 : -103;
        return S_OK;
    }
    STDMETHODIMP JVSetUIProperties(long* result) { log(L"setup"); *result = 0; return S_OK; }
    STDMETHODIMP JVRTOpen(BSTR spec, BSTR key, long* result)
    {
        *result = 0;
        if (!ready) { *result = -201; return S_OK; }
        if (open) { *result = -202; return S_OK; }
        std::string code = readAll(folder() + L"code.txt");
        if (!code.empty()) { *result = atol(code.c_str()); return S_OK; }
        std::wstring file = std::wstring(spec) + std::wstring(key) + L".rtd";
        CreateDirectoryW((folder() + L"cache").c_str(), NULL);
        std::wstring cached = folder() + L"cache\\" + file;
        CopyFileW((folder() + spec + L"_" + key + L".bin").c_str(), cached.c_str(), TRUE);
        std::string all = readAll(cached);
        if (all.empty()) { *result = -1; return S_OK; }
        files.clear();
        add(file, all);
        start(0);
        return S_OK;
    }
    STDMETHODIMP JVOpen(BSTR spec, BSTR period, long option, long* reads, long* downloads, BSTR* last, long* result)
    {
        *result = 0;
        *reads = *downloads = 0;
        *last = SysAllocString(L"");
        if (!ready) { *result = -201; return S_OK; }
        if (open) { *result = -202; return S_OK; }
        std::string code = readAll(folder() + L"code.txt");
        if (!code.empty()) { *result = atol(code.c_str()); return S_OK; }
        std::wostringstream s;
        s << L"JVOpen " << spec << L" " << period << L" " << option;
        log(s.str());
        stored = folder() + spec + L"_" + period + L"\\";
        files.clear();
        WIN32_FIND_DATAW found;
        HANDLE h = FindFirstFileW((stored + L"*.jvd").c_str(), &found); // NTFS では名前の順に見つかる
        if (h == INVALID_HANDLE_VALUE) { *result = -1; return S_OK; }
        do add(found.cFileName, readAll(stored + found.cFileName)); while (FindNextFileW(h, &found));
        FindClose(h);
        *reads = *downloads = (long)files.size();
        start(*downloads);
        return S_OK;
    }
    STDMETHODIMP JVStatus(long* result)
    {
        *result = !open || !waiting ? -203 : got < waiting ? got++ : got;
        return S_OK;
    }
    STDMETHODIMP JVSkip() { fileAt++; at = 0; return S_OK; }
    // 次の 1 件があれば NULL 以外。無ければ、戻り値を *result に入れる
    const std::string* next(BSTR* filename, long* result)
    {
        *filename = SysAllocString(open && fileAt < files.size() ? files[fileAt].name.c_str() : L"");
        if (!open) { *result = -203; return NULL; }
        if (got < waiting) { *result = -503; return NULL; }
        if (fileAt >= files.size()) { *result = 0; return NULL; }
        const File& f = files[fileAt];
        if (f.broken) { *result = -402; return NULL; }
        if (at >= f.records.size()) { fileAt++; at = 0; *result = -1; return NULL; }
        *result = (long)f.records[at].size();
        return &f.records[at++];
    }
    STDMETHODIMP JVGets(VARIANT* buff, long size, BSTR* filename, long* result)
    {
        if (!fileAt && !at) { std::wostringstream s; s << L"JVGets " << std::hex << V_VT(buff) << std::dec << L" " << size; log(s.str()); }
        if (readAll(folder() + L"crash.txt") == "JVGets" || size <= 0) return RPC_E_SERVERFAULT;
        const std::string* r = next(filename, result);
        if (!r) return S_OK;
        SAFEARRAY* data = SafeArrayCreateVector(VT_UI1, 0, (ULONG)r->size());
        memcpy(data->pvData, r->data(), r->size());
        if (V_VT(buff) == (VT_ARRAY | VT_UI1)) V_ARRAY(buff) = data; // 渡された配列は解放しない(仕様書の「JVGets について」)
        else if (V_VT(buff) == (VT_BYREF | VT_ARRAY | VT_UI1)) *V_ARRAYREF(buff) = data;
        else return E_INVALIDARG;
        return S_OK;
    }
    STDMETHODIMP JVRead(BSTR* buff, long* size, BSTR* filename, long* result)
    {
        if (!fileAt && !at) { std::wostringstream s; s << L"JVRead " << (*buff ? (int)SysStringLen(*buff) : -1) << L" " << *size; log(s.str()); }
        if (readAll(folder() + L"crash.txt") == "JVRead") return RPC_E_SERVERFAULT;
        const std::string* r = next(filename, result);
        if (!r) return S_OK;
        SysFreeString(*buff); // 渡された場所は解放し、新しく確保して返す(仕様書の【補足】)
        std::string form = readAll(folder() + L"form.txt");
        std::string dirty = *r + std::string(2, '\0') + "0123456789"; // 後ろにごみが付いていても読めること
        if (form == "2") *buff = SysAllocStringByteLen(dirty.data(), (UINT)dirty.size());
        else
        {
            UINT page = form == "1" ? 28591 : 932;
            int n = MultiByteToWideChar(page, 0, r->data(), (int)r->size(), NULL, 0);
            *buff = SysAllocStringLen(NULL, n);
            MultiByteToWideChar(page, 0, r->data(), (int)r->size(), *buff, n);
        }
        return S_OK;
    }
    STDMETHODIMP JVClose(long* result) { open = false; *result = 0; return S_OK; }
    STDMETHODIMP JVFiledelete(BSTR name, long* result)
    {
        log(std::wstring(L"delete ") + name);
        *result = DeleteFileW((folder() + L"cache\\" + name).c_str()) || DeleteFileW((stored + name).c_str()) ? 0 : -1;
        MoveFileW((stored + name + L".good").c_str(), (stored + name).c_str());
        return S_OK;
    }
};

class Factory : public IClassFactory
{
public:
    STDMETHODIMP QueryInterface(REFIID id, void** out)
    {
        if (id == IID_IUnknown || id == IID_IClassFactory) { *out = this; return S_OK; }
        *out = NULL;
        return E_NOINTERFACE;
    }
    STDMETHODIMP_(ULONG) AddRef() { return 2; }
    STDMETHODIMP_(ULONG) Release() { return 1; }
    STDMETHODIMP LockServer(BOOL) { return S_OK; }
    STDMETHODIMP CreateInstance(IUnknown* outer, REFIID id, void** out)
    {
        if (outer) return CLASS_E_NOAGGREGATION;
        wchar_t path[MAX_PATH];
        GetModuleFileNameW(self, path, MAX_PATH);
        std::wstring tlb(path);
        tlb = tlb.substr(0, tlb.rfind(L'\\')) + L"\\fakejv.tlb";
        ITypeLib* lib = NULL;
        HRESULT hr = LoadTypeLibEx(tlb.c_str(), REGKIND_NONE, &lib);
        if (FAILED(hr)) return hr;
        ITypeInfo* info = NULL;
        hr = lib->GetTypeInfoOfGuid(IID_IJVLink, &info);
        lib->Release();
        if (FAILED(hr)) return hr;
        Link* link = new Link(info);
        hr = link->QueryInterface(id, out);
        link->Release();
        return hr;
    }
};
static Factory factory;

STDAPI DllGetClassObject(REFCLSID, REFIID id, void** out) { return factory.QueryInterface(id, out); }
STDAPI DllCanUnloadNow() { return S_FALSE; }
BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, void*)
{
    if (reason == DLL_PROCESS_ATTACH) self = h;
    return TRUE;
}
