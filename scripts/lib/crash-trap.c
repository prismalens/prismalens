// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Preloaded by crash-rollback-proof.mjs: freezes or kills a process at a chosen rename, link or
// write, with nothing added to the product. $CRASH_TRAPS/arm holds one rule per line:
//   <id> <rename|link|write> <program glob> <path glob> <before|after> <nth> <stop|kill> <once 0|1>
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <fnmatch.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

struct rule {
	char id[64], op[16], exe[256], path[256], side[8], action[8];
	int nth, once, seen;
};
static struct rule rules[8];
static int count, writes;
static char dir[PATH_MAX / 2];

__attribute__((constructor)) static void load(void) {
	const char *from = getenv("CRASH_TRAPS");
	if (!from) return;
	snprintf(dir, sizeof dir, "%s", from);
	char file[PATH_MAX], exe[PATH_MAX], line[1024];
	snprintf(file, sizeof file, "%s/arm", dir);
	FILE *arm = fopen(file, "re");
	if (!arm) return;
	ssize_t length = readlink("/proc/self/exe", exe, sizeof exe - 1);
	exe[length < 0 ? 0 : length] = 0;
	while (count < 8 && fgets(line, sizeof line, arm)) {
		struct rule r;
		memset(&r, 0, sizeof r);
		if (sscanf(line, "%63s %15s %255s %255s %7s %d %7s %d", r.id, r.op, r.exe,
				r.path, r.side, &r.nth, r.action, &r.once) != 8 ||
			fnmatch(r.exe, exe, 0) != 0)
			continue;
		if (strcmp(r.op, "write") == 0) writes = 1;
		rules[count++] = r;
	}
	fclose(arm);
}

static void hit(const char *op, const char *path, const char *side) {
	int saved = errno;
	for (int i = 0; i < count; i++) {
		struct rule *r = &rules[i];
		if (strcmp(r->op, op) != 0 || strcmp(r->side, side) != 0 ||
			fnmatch(r->path, path, 0) != 0 ||
			__atomic_add_fetch(&r->seen, 1, __ATOMIC_SEQ_CST) < r->nth)
			continue;
		char reached[PATH_MAX], text[PATH_MAX + 64];
		snprintf(reached, sizeof reached, "%s/reached.%s", dir, r->id);
		int fd = open(reached, O_CREAT | O_WRONLY | O_APPEND | O_CLOEXEC | (r->once ? O_EXCL : 0), 0600);
		if (fd < 0) continue;
		int size = snprintf(text, sizeof text, "%d %s\n", getpid(), path);
		syscall(SYS_write, fd, text, size);
		close(fd);
		// To this thread: it stops before it returns, so not one more call of the program runs.
		syscall(SYS_tgkill, getpid(), syscall(SYS_gettid),
			strcmp(r->action, "kill") == 0 ? SIGKILL : SIGSTOP);
	}
	errno = saved;
}

static const char *absolute(int at, const char *path, char *out) {
	char link[64], base[PATH_MAX];
	if (path[0] == '/') return path;
	if (at == AT_FDCWD) snprintf(link, sizeof link, "/proc/self/cwd");
	else snprintf(link, sizeof link, "/proc/self/fd/%d", at);
	ssize_t length = readlink(link, base, sizeof base - 1);
	base[length < 0 ? 0 : length] = 0;
	snprintf(out, 2 * PATH_MAX, "%s/%s", base, path);
	return out;
}

#define REAL(type, name, ...) \
	static type (*real)(__VA_ARGS__); \
	if (!real) real = (type(*)(__VA_ARGS__))dlsym(RTLD_NEXT, name)
#define MOVE(op, at, to, call) \
	if (!count) return call; \
	char buffer[2 * PATH_MAX]; \
	const char *path = absolute(at, to, buffer); \
	hit(op, path, "before"); \
	int result = call; \
	if (result == 0) hit(op, path, "after"); \
	return result

int rename(const char *from, const char *to) {
	REAL(int, "rename", const char *, const char *);
	MOVE("rename", AT_FDCWD, to, real(from, to));
}
int renameat(int fromAt, const char *from, int toAt, const char *to) {
	REAL(int, "renameat", int, const char *, int, const char *);
	MOVE("rename", toAt, to, real(fromAt, from, toAt, to));
}
int renameat2(int fromAt, const char *from, int toAt, const char *to, unsigned int flags) {
	REAL(int, "renameat2", int, const char *, int, const char *, unsigned int);
	MOVE("rename", toAt, to, real(fromAt, from, toAt, to, flags));
}
int link(const char *from, const char *to) {
	REAL(int, "link", const char *, const char *);
	MOVE("link", AT_FDCWD, to, real(from, to));
}
int linkat(int fromAt, const char *from, int toAt, const char *to, int flags) {
	REAL(int, "linkat", int, const char *, int, const char *, int);
	MOVE("link", toAt, to, real(fromAt, from, toAt, to, flags));
}

#define WRITE(call) \
	if (!writes) return call; \
	char name[64], path[PATH_MAX]; \
	int before = errno; \
	snprintf(name, sizeof name, "/proc/self/fd/%d", fd); \
	ssize_t length = readlink(name, path, sizeof path - 1); \
	path[length < 0 ? 0 : length] = 0; \
	errno = before; \
	hit("write", path, "before"); \
	ssize_t result = call; \
	if (result >= 0) hit("write", path, "after"); \
	return result

ssize_t write(int fd, const void *data, size_t size) {
	REAL(ssize_t, "write", int, const void *, size_t);
	WRITE(real(fd, data, size));
}
ssize_t pwrite(int fd, const void *data, size_t size, off_t at) {
	REAL(ssize_t, "pwrite", int, const void *, size_t, off_t);
	WRITE(real(fd, data, size, at));
}
ssize_t pwrite64(int fd, const void *data, size_t size, off64_t at) {
	REAL(ssize_t, "pwrite64", int, const void *, size_t, off64_t);
	WRITE(real(fd, data, size, at));
}
