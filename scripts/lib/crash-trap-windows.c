// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// crash-trap.c for Windows: loaded into Node by NODE_OPTIONS and into Windows PowerShell as a .NET
// profiler, it freezes or ends the process at a chosen rename, link or write. It reads the same
// rules, and jumps in at ntdll, below every caller. A file emptied by opening it counts as "rename
// before", and one deleted as "rename after", since that is how some writers replace a file.
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#include <windows.h>
#include <winternl.h>
#include <stdio.h>
#include <string.h>
#include <wctype.h>

#define LONGEST 2048

struct rule {
	char id[64], op[16], side[8], action[8];
	wchar_t exe[256], path[256];
	int nth, once;
	volatile LONG seen;
};
static struct rule rules[8];
static int count, writes;
static wchar_t dir[LONGEST];
static DWORD inside;

typedef NTSTATUS(NTAPI *setInformation)(HANDLE, PIO_STATUS_BLOCK, PVOID, ULONG, int);
typedef NTSTATUS(NTAPI *createFile)(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES, PIO_STATUS_BLOCK,
	PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG);
typedef NTSTATUS(NTAPI *writeFile)(HANDLE, HANDLE, PVOID, PVOID, PIO_STATUS_BLOCK, PVOID, ULONG,
	PLARGE_INTEGER, PULONG);
typedef NTSTATUS(NTAPI *copyChunk)(HANDLE, HANDLE, HANDLE, PIO_STATUS_BLOCK, ULONG, PLARGE_INTEGER,
	PLARGE_INTEGER, PULONG, PULONG, ULONG);
static setInformation realSet;
static createFile realCreate;
static writeFile realWrite;
static copyChunk realCopy;

static int glob(const wchar_t *p, const wchar_t *s) {
	for (; *p; p++, s++) {
		if (*p == L'*') {
			for (;; s++) {
				if (glob(p + 1, s)) return 1;
				if (!*s) return 0;
			}
		}
		if (!*s || towlower(*p) != towlower(*s)) return 0;
	}
	return !*s;
}

/** One spelling for the rules: no \??\ or \\?\ in front, and / between folders. */
static void plain(wchar_t *path) {
	if (!wcsncmp(path, L"\\??\\", 4) || !wcsncmp(path, L"\\\\?\\", 4))
		memmove(path, path + 4, (wcslen(path + 4) + 1) * sizeof *path);
	for (; *path; path++)
		if (*path == L'\\') *path = L'/';
}

static void hit(const char *op, const wchar_t *path, const char *side) {
	DWORD saved = GetLastError();
	TlsSetValue(inside, (void *)1);
	for (int i = 0; i < count; i++) {
		struct rule *r = &rules[i];
		if (strcmp(r->op, op) || strcmp(r->side, side) || !glob(r->path, path) ||
			InterlockedIncrement(&r->seen) < r->nth)
			continue;
		wchar_t reached[LONGEST + 80];
		char text[4 * LONGEST];
		_snwprintf(reached, LONGEST + 80, L"%ls\\reached.%hs", dir, r->id);
		HANDLE file = CreateFileW(reached, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL,
			r->once ? CREATE_NEW : OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
		if (file == INVALID_HANDLE_VALUE) continue;
		int size = snprintf(text, sizeof text, "%lu %ls\n", GetCurrentProcessId(), path);
		DWORD done;
		if (size > 0) WriteFile(file, text, (DWORD)size, &done, NULL);
		CloseHandle(file);
		// Neither returns to the program first, so not one more call of it runs.
		if (!strcmp(r->action, "kill")) TerminateProcess(GetCurrentProcess(), 1);
		((NTSTATUS(NTAPI *)(HANDLE))(void *)GetProcAddress(GetModuleHandleW(L"ntdll.dll"),
			"NtSuspendProcess"))(GetCurrentProcess());
	}
	TlsSetValue(inside, NULL);
	SetLastError(saved);
}

static int fromHandle(HANDLE file, wchar_t *path) {
	// A pipe can hold a name query until its other end answers.
	if (GetFileType(file) != FILE_TYPE_DISK) return 0;
	DWORD length = GetFinalPathNameByHandleW(file, path, LONGEST, FILE_NAME_NORMALIZED);
	if (!length || length >= LONGEST) return 0;
	plain(path);
	return 1;
}

static int fromText(const wchar_t *text, ULONG bytes, wchar_t *path) {
	size_t length = bytes / sizeof *text;
	if (length >= LONGEST) return 0;
	memcpy(path, text, bytes);
	path[length] = 0;
	plain(path);
	return 1;
}

/** FILE_RENAME_INFORMATION and FILE_LINK_INFORMATION share this shape. */
struct target {
	ULONG flags;
	HANDLE root;
	ULONG length;
	wchar_t name[1];
};

static NTSTATUS NTAPI onSet(HANDLE file, PIO_STATUS_BLOCK io, PVOID info, ULONG size, int kind) {
	int renames = kind == 10 || kind == 56 || kind == 65 || kind == 66;
	int links = kind == 11 || kind == 57 || kind == 72 || kind == 73;
	int deletes = (kind == 13 && *(BOOLEAN *)info) || (kind == 64 && (*(ULONG *)info & 1));
	wchar_t path[LONGEST];
	if (TlsGetValue(inside) || !(renames || links || deletes)) return realSet(file, io, info, size, kind);
	TlsSetValue(inside, (void *)1);
	DWORD saved = GetLastError();
	const struct target *to = info;
	int known = deletes ? fromHandle(file, path)
		: to->root ? 0 : fromText(to->name, to->length, path);
	SetLastError(saved);
	TlsSetValue(inside, NULL);
	const char *op = links ? "link" : "rename";
	if (known && !deletes) hit(op, path, "before");
	NTSTATUS status = realSet(file, io, info, size, kind);
	if (known && status >= 0) hit(op, path, "after");
	return status;
}

static NTSTATUS NTAPI onCreate(PHANDLE file, ACCESS_MASK access, POBJECT_ATTRIBUTES about,
	PIO_STATUS_BLOCK io, PLARGE_INTEGER allocation, ULONG attributes, ULONG share, ULONG disposition,
	ULONG options, PVOID ea, ULONG eaSize) {
	wchar_t path[LONGEST];
	int empties = disposition == 0 || disposition == 4 || disposition == 5;
	if (empties && !TlsGetValue(inside) && about && !about->RootDirectory && about->ObjectName &&
		fromText(about->ObjectName->Buffer, about->ObjectName->Length, path))
		hit("rename", path, "before");
	return realCreate(file, access, about, io, allocation, attributes, share, disposition, options, ea,
		eaSize);
}

static int written(HANDLE file, wchar_t *path) {
	if (!writes || TlsGetValue(inside)) return 0;
	TlsSetValue(inside, (void *)1);
	DWORD saved = GetLastError();
	int known = fromHandle(file, path);
	SetLastError(saved);
	TlsSetValue(inside, NULL);
	return known;
}

static NTSTATUS NTAPI onWrite(HANDLE file, HANDLE event, PVOID apc, PVOID context,
	PIO_STATUS_BLOCK io, PVOID buffer, ULONG length, PLARGE_INTEGER offset, PULONG key) {
	wchar_t path[LONGEST];
	int known = written(file, path);
	if (known) hit("write", path, "before");
	NTSTATUS status = realWrite(file, event, apc, context, io, buffer, length, offset, key);
	if (known && status >= 0) hit("write", path, "after");
	return status;
}

/** How newer Windows versions copy a file. */
static NTSTATUS NTAPI onCopy(HANDLE from, HANDLE to, HANDLE event, PIO_STATUS_BLOCK io, ULONG length,
	PLARGE_INTEGER source, PLARGE_INTEGER offset, PULONG fromKey, PULONG toKey, ULONG flags) {
	wchar_t path[LONGEST];
	int known = written(to, path);
	if (known) hit("write", path, "before");
	NTSTATUS status = realCopy(from, to, event, io, length, source, offset, fromKey, toKey, flags);
	if (known && status >= 0) hit("write", path, "after");
	return status;
}

/** Jumps from ntdll's `name` to `to`; `real` becomes a way to call the original. */
static int divert(const char *name, void *to, void **real) {
	unsigned char *at = (unsigned char *)(void *)GetProcAddress(GetModuleHandleW(L"ntdll.dll"), name);
	// mov r10,rcx; mov eax,<call>; test byte ptr [0x7ffe0308],1: 16 bytes that run anywhere.
	if (!at || memcmp(at, "\x4c\x8b\xd1\xb8", 4) || memcmp(at + 8, "\xf6\x04\x25\x08", 4)) return 0;
	unsigned char *original = VirtualAlloc(NULL, 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
	if (!original) return 0;
	// jmp [the 8 bytes that follow]
	unsigned char jump[16] = {0xff, 0x25, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x90, 0x90};
	void *rest = at + 16;
	memcpy(original, at, 16);
	memcpy(jump + 6, &rest, 8);
	memcpy(original + 16, jump, 16);
	*real = original;
	memcpy(jump + 6, &to, 8);
	DWORD was;
	if (!VirtualProtect(at, 16, PAGE_EXECUTE_READWRITE, &was)) return 0;
	memcpy(at, jump, 16);
	VirtualProtect(at, 16, was, &was);
	return FlushInstructionCache(GetCurrentProcess(), at, 16);
}

static void widen(const char *from, wchar_t *to) {
	MultiByteToWideChar(CP_UTF8, 0, from, -1, to, 256);
}

static void load(void) {
	wchar_t name[LONGEST + 80], exe[LONGEST];
	DWORD length = GetEnvironmentVariableW(L"CRASH_TRAPS", dir, LONGEST), size = LONGEST, read = 0;
	if (!length || length >= LONGEST) return;
	// The real path: the one in the command line goes through bin\..
	if (!QueryFullProcessImageNameW(GetCurrentProcess(), 0, exe, &size)) return;
	plain(exe);
	_snwprintf(name, LONGEST + 80, L"%ls\\arm", dir);
	HANDLE arm = CreateFileW(name, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
		NULL, OPEN_EXISTING, 0, NULL);
	if (arm == INVALID_HANDLE_VALUE) return;
	static char text[8192];
	ReadFile(arm, text, sizeof text - 1, &read, NULL);
	CloseHandle(arm);
	for (char *line = strtok(text, "\n"); line && count < 8; line = strtok(NULL, "\n")) {
		struct rule r;
		char program[256], path[256];
		memset(&r, 0, sizeof r);
		if (sscanf(line, "%63s %15s %255s %255s %7s %d %7s %d", r.id, r.op, program, path, r.side,
				&r.nth, r.action, &r.once) != 8)
			continue;
		widen(program, r.exe);
		widen(path, r.path);
		if (!glob(r.exe, exe)) continue;
		if (!strcmp(r.op, "write")) writes = 1;
		rules[count++] = r;
	}
	if (!count) return;
	inside = TlsAlloc();
	int ready = divert("NtSetInformationFile", (void *)onSet, (void **)&realSet) &&
		divert("NtCreateFile", (void *)onCreate, (void **)&realCreate) &&
		divert("NtWriteFile", (void *)onWrite, (void **)&realWrite);
	if (ready && GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtCopyFileChunk"))
		ready = divert("NtCopyFileChunk", (void *)onCopy, (void **)&realCopy);
	if (ready) return;
	// The proof looks for this: a trap that can't be set must not read as one that never fired.
	_snwprintf(name, LONGEST + 80, L"%ls\\unarmed.%lu", dir, GetCurrentProcessId());
	CloseHandle(CreateFileW(name, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, 0, NULL));
}

/** .NET asks for the profiler here; it gets none, and the library stays for its hooks. */
__declspec(dllexport) HRESULT WINAPI DllGetClassObject(const GUID *a, const GUID *b, void **c) {
	(void)a, (void)b;
	*c = NULL;
	return (HRESULT)0x80040111L;
}

BOOL WINAPI DllMain(HINSTANCE self, DWORD reason, LPVOID reserved) {
	(void)reserved;
	if (reason != DLL_PROCESS_ATTACH) return TRUE;
	HMODULE kept;
	GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
		(LPCWSTR)(void *)self, &kept);
	load();
	return TRUE;
}
