// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What /proc and signals give crash-rollback-proof.mjs on Linux: the processes with <tag> in their
// environment, or <folder> in their program or command line.
//   crash-processes list|kill|resume <tag> <folder>
// list prints "<pid>\t<program>\t<command line>"; kill freezes all of them before it ends any.
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#include <windows.h>
#include <tlhelp32.h>
#include <winternl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct found {
	DWORD pid;
	HANDLE handle;
	wchar_t program[2048], *command;
};
static struct found all[256];
typedef NTSTATUS(NTAPI *query)(HANDLE, int, PVOID, ULONG, PULONG);
typedef NTSTATUS(NTAPI *control)(HANDLE);
static query ask;
static control suspend, resume;

/** A zero-ended copy of `size` bytes at `at` in the process; its own zeros become newlines. */
static wchar_t *copy(HANDLE process, const void *at, SIZE_T size) {
	wchar_t *text = calloc(1, size + 2 * sizeof(wchar_t));
	SIZE_T got = 0;
	if (text) ReadProcessMemory(process, at, text, size, &got);
	for (SIZE_T i = 0; text && i + 1 < got / sizeof(wchar_t); i++)
		if (!text[i]) text[i] = L'\n';
	return text;
}

static int holds(const wchar_t *text, const wchar_t *part) {
	size_t length = wcslen(part);
	for (; text && *text; text++)
		if (!_wcsnicmp(text, part, length)) return 1;
	return 0;
}

static int look(const wchar_t *tag, const wchar_t *folder) {
	int n = 0;
	HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
	PROCESSENTRY32W entry = {.dwSize = sizeof entry};
	for (BOOL more = Process32FirstW(snapshot, &entry); more && n < 256;
		more = Process32NextW(snapshot, &entry)) {
		struct found *f = &all[n];
		if (entry.th32ProcessID == GetCurrentProcessId()) continue;
		f->pid = entry.th32ProcessID;
		f->handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ | PROCESS_SUSPEND_RESUME |
			PROCESS_TERMINATE | SYNCHRONIZE, FALSE, f->pid);
		if (!f->handle) continue;
		PROCESS_BASIC_INFORMATION basic;
		unsigned char *block = NULL;
		DWORD size = 2048;
		f->program[0] = 0;
		QueryFullProcessImageNameW(f->handle, 0, f->program, &size);
		// PEB.ProcessParameters, then its CommandLine, Environment and EnvironmentSize, on x64.
		if (ask(f->handle, 0, &basic, sizeof basic, NULL) >= 0 && basic.PebBaseAddress)
			ReadProcessMemory(f->handle, (char *)basic.PebBaseAddress + 0x20, &block, sizeof block, NULL);
		UNICODE_STRING line = {0};
		void *environment = NULL;
		SIZE_T length = 0;
		if (block) {
			ReadProcessMemory(f->handle, block + 0x70, &line, sizeof line, NULL);
			ReadProcessMemory(f->handle, block + 0x80, &environment, sizeof environment, NULL);
			ReadProcessMemory(f->handle, block + 0x3f0, &length, sizeof length, NULL);
		}
		f->command = copy(f->handle, line.Buffer, line.Length);
		wchar_t *variables = copy(f->handle, environment, length < (1 << 20) ? length : 0);
		int mine = WaitForSingleObject(f->handle, 0) == WAIT_TIMEOUT &&
			(holds(variables, tag) || holds(f->command, folder) || holds(f->program, folder));
		free(variables);
		if (mine) n++;
		else {
			free(f->command);
			CloseHandle(f->handle);
		}
	}
	CloseHandle(snapshot);
	return n;
}

int wmain(int argc, wchar_t **argv) {
	if (argc != 4) return 2;
	HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
	ask = (query)(void *)GetProcAddress(ntdll, "NtQueryInformationProcess");
	suspend = (control)(void *)GetProcAddress(ntdll, "NtSuspendProcess");
	resume = (control)(void *)GetProcAddress(ntdll, "NtResumeProcess");
	int n = look(argv[2], argv[3]);
	if (!wcscmp(argv[1], L"list")) {
		for (int i = 0; i < n; i++) {
			char text[32768];
			for (wchar_t *c = all[i].command; c && *c; c++)
				if (*c < L' ' || *c > L'~') *c = L' ';
			int size = _snprintf(text, sizeof text, "%lu\t%ls\t%ls\n", all[i].pid, all[i].program,
				all[i].command ? all[i].command : L"");
			fwrite(text, 1, size > 0 ? (size_t)size : 0, stdout);
		}
		return 0;
	}
	if (!wcscmp(argv[1], L"resume")) {
		for (int i = 0; i < n; i++) resume(all[i].handle);
		return 0;
	}
	// One that started while the others froze is found by the next look.
	for (int round = 0; n && round < 50; round++, n = look(argv[2], argv[3])) {
		for (int i = 0; i < n; i++) suspend(all[i].handle);
		int late = n;
		if (round == 0 && (late = look(argv[2], argv[3])) > n)
			for (int i = 0; i < late; i++) suspend(all[i].handle);
		for (int i = 0; i < late; i++) TerminateProcess(all[i].handle, 1);
		for (int i = 0; i < late; i++) WaitForSingleObject(all[i].handle, 10000);
	}
	return n ? 1 : 0;
}
