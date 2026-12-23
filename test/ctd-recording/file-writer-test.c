/* CTD OBS: tests for libobs/util/buffered-file-serializer.c (the Hybrid MP4 output's file writer) on a disk that
 * can't be opened, fails, fills up, stops answering or is only slow.
 *
 * The disk is a FILE made with fopencookie: os_fopen below gives one for every path that starts with "fake:", and its
 * write and close do what the test asked for (fail with an errno, block until released, sleep). The writer's stall
 * and close times (CTD_IO_STALL_TIMEOUT_MS and CTD_IO_CLOSE_TIMEOUT_MS, 10 s and 30 s in OBS) are variables here, so
 * a test takes a few seconds. The times the tests check leave room for a busy machine.
 *
 * What OBS 33.0.1 did, and these tests keep fixed:
 *   - a write error while the writer waited for room in a full buffer: the writer waited for ever
 *     (error_wakes_waiting_writer);
 *   - a write that never returns: the writer waited for ever once the buffer was full, and closing the file waited
 *     for ever (disk_never_answers, disk_stops_answering_at_close);
 *   - an error at close was dropped (error_at_close).
 * A slow disk that keeps writing must lose nothing and must not be given up on (slow_disk_is_waited_for). */

#include <errno.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

static unsigned long test_stall_ms = 1000;
static unsigned long test_close_ms = 1000;
#define CTD_IO_STALL_TIMEOUT_MS test_stall_ms
#define CTD_IO_CLOSE_TIMEOUT_MS test_close_ms
#include "../../libobs/util/buffered-file-serializer.c"

/* --- what the rest of libobs/util/platform.c would give ------------------------------------------------------ */

void os_breakpoint(void) {}

void os_oom(void)
{
	abort();
}

size_t os_utf8_to_wcs_ptr(const char *str, size_t len, wchar_t **pstr)
{
	(void)str;
	(void)len;
	*pstr = NULL;
	return 0;
}

size_t os_mbs_to_utf8_ptr(const char *str, size_t len, char **pstr)
{
	(void)str;
	(void)len;
	*pstr = NULL;
	return 0;
}

int os_fseeki64(FILE *file, int64_t offset, int origin)
{
	return fseeko(file, offset, origin);
}

/* --- the fake disk -------------------------------------------------------------------------------------------- */

struct fake_disk {
	pthread_mutex_t mutex;
	pthread_cond_t cond;

	uint8_t *data;
	size_t size;
	size_t capacity;
	size_t pos;

	/* what the test asked for */
	size_t fail_after; /* writes fail once this many bytes are on the disk (SIZE_MAX: never) */
	int fail_errno;
	size_t block_after; /* writes block once this many bytes are on the disk, until released */
	bool released;
	int release_errno; /* what a blocked write returns when released: 0 writes, else fails with it */
	unsigned write_delay_ms;
	int close_errno;

	/* what happened */
	size_t write_calls;
	bool blocked_now;
	bool closed;
};

static struct fake_disk disk;

static void disk_reset(void)
{
	free(disk.data);
	memset(&disk, 0, sizeof(disk));
	pthread_mutex_init(&disk.mutex, NULL);
	pthread_cond_init(&disk.cond, NULL);
	disk.fail_after = SIZE_MAX;
	disk.block_after = SIZE_MAX;
}

static ssize_t disk_write(void *cookie, const char *buf, size_t size)
{
	struct fake_disk *d = cookie;

	pthread_mutex_lock(&d->mutex);
	d->write_calls++;

	if (d->size >= d->block_after) {
		d->blocked_now = true;
		pthread_cond_broadcast(&d->cond);
		while (!d->released) {
			pthread_cond_wait(&d->cond, &d->mutex);
		}
		d->blocked_now = false;
		if (d->release_errno) {
			errno = d->release_errno;
			pthread_mutex_unlock(&d->mutex);
			return 0;
		}
	}

	if (d->size >= d->fail_after) {
		errno = d->fail_errno;
		pthread_mutex_unlock(&d->mutex);
		return 0;
	}

	unsigned delay = d->write_delay_ms;
	pthread_mutex_unlock(&d->mutex);
	if (delay) {
		usleep(delay * 1000);
	}
	pthread_mutex_lock(&d->mutex);

	if (d->pos + size > d->capacity) {
		d->capacity = (d->pos + size) * 2;
		d->data = realloc(d->data, d->capacity);
	}
	memcpy(d->data + d->pos, buf, size);
	d->pos += size;
	if (d->pos > d->size) {
		d->size = d->pos;
	}

	pthread_mutex_unlock(&d->mutex);
	return (ssize_t)size;
}

static int disk_seek(void *cookie, off64_t *offset, int whence)
{
	struct fake_disk *d = cookie;
	int ret = 0;

	pthread_mutex_lock(&d->mutex);
	if (whence == SEEK_SET) {
		d->pos = (size_t)*offset;
	} else if (whence == SEEK_CUR) {
		d->pos += (size_t)*offset;
	} else {
		ret = -1;
	}
	*offset = (off64_t)d->pos;
	pthread_mutex_unlock(&d->mutex);
	return ret;
}

static int disk_close(void *cookie)
{
	struct fake_disk *d = cookie;
	int ret = 0;

	pthread_mutex_lock(&d->mutex);
	d->closed = true;
	if (d->close_errno) {
		errno = d->close_errno;
		ret = -1;
	}
	pthread_cond_broadcast(&d->cond);
	pthread_mutex_unlock(&d->mutex);
	return ret;
}

FILE *os_fopen(const char *path, const char *mode)
{
	if (strncmp(path, "fake:", 5) != 0) {
		return fopen(path, mode);
	}

	cookie_io_functions_t io = {.read = NULL, .write = disk_write, .seek = disk_seek, .close = disk_close};
	FILE *file = fopencookie(&disk, mode, io);
	/* no stdio buffer: one fwrite of the writer is one write to the disk */
	if (file) {
		setvbuf(file, NULL, _IONBF, 0);
	}
	return file;
}

static void disk_release(int with_errno)
{
	pthread_mutex_lock(&disk.mutex);
	disk.released = true;
	disk.release_errno = with_errno;
	pthread_cond_broadcast(&disk.cond);
	pthread_mutex_unlock(&disk.mutex);
}

static bool disk_is(bool *flag)
{
	bool result;
	pthread_mutex_lock(&disk.mutex);
	result = *flag;
	pthread_mutex_unlock(&disk.mutex);
	return result;
}

/* waits until the disk says so, at most timeout_ms; true if it did */
static bool disk_wait(bool *flag, unsigned timeout_ms)
{
	struct timespec until;
	bool result;

	clock_gettime(CLOCK_REALTIME, &until);
	until.tv_sec += timeout_ms / 1000;
	until.tv_nsec += (long)(timeout_ms % 1000) * 1000000L;
	if (until.tv_nsec >= 1000000000L) {
		until.tv_sec++;
		until.tv_nsec -= 1000000000L;
	}

	pthread_mutex_lock(&disk.mutex);
	while (!*flag) {
		if (pthread_cond_timedwait(&disk.cond, &disk.mutex, &until) != 0) {
			break;
		}
	}
	result = *flag;
	pthread_mutex_unlock(&disk.mutex);
	return result;
}

/* --- helpers -------------------------------------------------------------------------------------------------- */

static int failures = 0;
static int checks = 0;

#define CHECK(cond)                                                           \
	do {                                                                  \
		checks++;                                                     \
		if (!(cond)) {                                                \
			failures++;                                           \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
		}                                                             \
	} while (0)

static uint64_t now_ms(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (uint64_t)ts.tv_sec * 1000 + (uint64_t)ts.tv_nsec / 1000000;
}

static uint8_t *pattern(size_t size)
{
	uint8_t *data = malloc(size);
	for (size_t i = 0; i < size; i++) {
		data[i] = (uint8_t)((i * 31 + (i >> 8)) & 0xff);
	}
	return data;
}

static bool disk_holds(const uint8_t *expected, size_t size)
{
	bool same;
	pthread_mutex_lock(&disk.mutex);
	same = disk.size == size && memcmp(disk.data, expected, size) == 0;
	pthread_mutex_unlock(&disk.mutex);
	return same;
}

/* writes all of data in pieces of piece bytes; false as soon as a write is refused */
static bool write_all(struct serializer *s, const uint8_t *data, size_t size, size_t piece)
{
	for (size_t done = 0; done < size;) {
		size_t n = size - done < piece ? size - done : piece;
		if (s_write(s, data + done, n) != n) {
			return false;
		}
		done += n;
	}
	return true;
}

static void *release_with_error_soon(void *param)
{
	int *error = param;
	bool blocked = disk_wait(&disk.blocked_now, 5000);
	usleep(200 * 1000); /* long enough for the writer to fill the buffer and wait for room */
	if (blocked) {
		disk_release(*error);
	}
	return NULL;
}

#define KIB 1024
#define MIB (1024 * 1024)

/* --- tests ---------------------------------------------------------------------------------------------------- */

static void cannot_open(void)
{
	struct serializer s = {0};

	errno = 0;
	CHECK(!buffered_file_serializer_init_defaults(&s, "/ctd-no-such-folder/recording.mp4"));
	CHECK(errno == ENOENT); /* the reason survives the cleanup, for the output's error message */
}

static void healthy_disk(void)
{
	struct serializer s = {0};
	size_t size = 5 * MIB + 123;
	uint8_t *data = pattern(size);

	disk_reset();
	CHECK(buffered_file_serializer_init_defaults(&s, "fake:healthy"));

	/* like the MP4 muxer: a placeholder first, the data, then back to fill the placeholder in */
	uint8_t zeros[64] = {0};
	CHECK(s_write(&s, zeros, sizeof(zeros)) == sizeof(zeros));
	CHECK(write_all(&s, data + 64, size - 64, 100 * KIB + 7));
	CHECK(serializer_seek(&s, 0, SERIALIZE_SEEK_START) == 0);
	CHECK(s_write(&s, data, 64) == 64);
	CHECK(serializer_get_pos(&s) == 64);
	CHECK(buffered_file_serializer_get_error(&s) == 0);

	CHECK(buffered_file_serializer_close(&s) == 0);
	CHECK(disk.closed);
	CHECK(disk_holds(data, size));
	free(data);
}

/* a write fails part of the way: the writer is told (position -1), with the reason */
static void write_error_midway(int error)
{
	struct serializer s = {0};
	size_t size = 4 * MIB;
	uint8_t *data = pattern(size);

	disk_reset();
	disk.fail_after = 1 * MIB;
	disk.fail_errno = error;
	CHECK(buffered_file_serializer_init_defaults(&s, "fake:error"));

	write_all(&s, data, size, 256 * KIB);
	/* the I/O thread reports within moments */
	uint64_t start = now_ms();
	while (serializer_get_pos(&s) != -1 && now_ms() - start < 5000) {
		usleep(10 * 1000);
	}

	CHECK(serializer_get_pos(&s) == -1);
	CHECK(buffered_file_serializer_get_error(&s) == error);
	CHECK(s_write(&s, data, 16) == 0);

	start = now_ms();
	CHECK(buffered_file_serializer_close(&s) == error);
	CHECK(now_ms() - start < 500);
	CHECK(disk.closed);
	free(data);
}

/* OBS 33.0.1: the writer waited for room in the full buffer, the write failed, and nothing ever woke the writer */
static void error_wakes_waiting_writer(void)
{
	struct serializer s = {0};
	size_t size = 2 * MIB;
	uint8_t *data = pattern(size);
	pthread_t helper;
	int error = EIO;

	disk_reset();
	disk.block_after = 0;  /* the first write blocks, then fails */
	test_stall_ms = 10000; /* far longer than the test: it must be the error that wakes the writer */
	CHECK(buffered_file_serializer_init(&s, "fake:error-while-waiting", 256 * KIB, 64 * KIB));

	pthread_create(&helper, NULL, release_with_error_soon, &error);
	uint64_t start = now_ms();
	CHECK(!write_all(&s, data, size, 64 * KIB));
	CHECK(now_ms() - start < 5000);
	pthread_join(helper, NULL);

	CHECK(serializer_get_pos(&s) == -1);
	CHECK(buffered_file_serializer_get_error(&s) == EIO);
	CHECK(buffered_file_serializer_close(&s) == EIO);
	CHECK(disk.closed);
	test_stall_ms = 1000;
	free(data);
}

/* a write never returns. The writer gives up after the stall time instead of never, closing gives up at once, nothing
 * the stuck thread uses is freed, and when the disk answers after all the thread finishes the file and frees it. */
static void disk_never_answers(void)
{
	struct serializer s = {0};
	size_t size = 2 * MIB;
	uint8_t *data = pattern(size);

	disk_reset();
	disk.block_after = 0;
	test_stall_ms = 700;
	test_close_ms = 30000; /* far longer than the test: closing must not wait a second time */
	CHECK(buffered_file_serializer_init(&s, "fake:stuck", 256 * KIB, 64 * KIB));

	uint64_t start = now_ms();
	CHECK(!write_all(&s, data, size, 64 * KIB));
	uint64_t waited = now_ms() - start;
	CHECK(waited >= 600 && waited < 5000);
	CHECK(serializer_get_pos(&s) == -1);
	CHECK(buffered_file_serializer_get_error(&s) == ETIMEDOUT);
	CHECK(s_write(&s, data, 16) == 0); /* refused at once from now on */

	start = now_ms();
	CHECK(buffered_file_serializer_close(&s) == ETIMEDOUT);
	CHECK(now_ms() - start < 5000); /* it already knows the disk is stuck: no second full wait */
	CHECK(!disk_is(&disk.closed));
	CHECK(disk_is(&disk.blocked_now)); /* still inside the write, with its buffer */

	/* the disk answers after all: the abandoned thread writes what was accepted, closes and frees itself (a use
	 * after free here is what AddressSanitizer is run for) */
	disk_release(0);
	CHECK(disk_wait(&disk.closed, 5000));
	CHECK(disk.size > 0 && disk.size < size); /* what the buffer had taken, not the refused rest */
	CHECK(memcmp(disk.data, data, disk.size) == 0);
	usleep(100 * 1000); /* let the thread finish freeing before the next test reuses the disk */
	test_stall_ms = 1000;
	test_close_ms = 1000;
	free(data);
}

/* everything fitted in the buffer, and the disk stops answering only when the file is closed (Stop): close returns
 * after the close time with ETIMEDOUT, and the file is completed later if the disk comes back */
static void disk_stops_answering_at_close(void)
{
	struct serializer s = {0};
	size_t size = 300 * KIB;
	uint8_t *data = pattern(size);

	disk_reset();
	disk.block_after = 0;
	test_close_ms = 700;
	CHECK(buffered_file_serializer_init_defaults(&s, "fake:stuck-at-close"));
	CHECK(write_all(&s, data, size, 50 * KIB));
	CHECK(buffered_file_serializer_get_error(&s) == 0);

	uint64_t start = now_ms();
	CHECK(buffered_file_serializer_close(&s) == ETIMEDOUT);
	uint64_t waited = now_ms() - start;
	CHECK(waited >= 600 && waited < 5000);
	CHECK(!disk_is(&disk.closed));

	disk_release(0);
	CHECK(disk_wait(&disk.closed, 5000));
	CHECK(disk_holds(data, size));
	usleep(100 * 1000);
	test_close_ms = 1000;
	free(data);
}

/* a slow disk that keeps writing: every chunk takes 150 ms, the whole file far longer than the stall and close times,
 * and the buffer is full most of the time. Nothing is refused, nothing is lost, and close waits until all of it is
 * written. */
static void slow_disk_is_waited_for(void)
{
	struct serializer s = {0};
	size_t size = 2 * MIB;
	uint8_t *data = pattern(size);

	disk_reset();
	disk.write_delay_ms = 150;
	test_stall_ms = 1500;
	test_close_ms = 1500;
	CHECK(buffered_file_serializer_init(&s, "fake:slow", 256 * KIB, 64 * KIB));

	uint64_t start = now_ms();
	CHECK(write_all(&s, data, size, 64 * KIB));
	CHECK(buffered_file_serializer_get_error(&s) == 0);
	CHECK(buffered_file_serializer_close(&s) == 0);
	uint64_t took = now_ms() - start;

	CHECK(took >= 3 * 1500); /* several stall and close times long: it was not given up on */
	CHECK(disk.closed);
	CHECK(disk_holds(data, size));
	test_stall_ms = 1000;
	test_close_ms = 1000;
	free(data);
}

/* the last writes fail only when the file is closed (a network disk reports late): OBS 33.0.1 dropped that error */
static void error_at_close(void)
{
	struct serializer s = {0};
	size_t size = 200 * KIB;
	uint8_t *data = pattern(size);

	disk_reset();
	disk.close_errno = ENOSPC;
	CHECK(buffered_file_serializer_init_defaults(&s, "fake:error-at-close"));
	CHECK(write_all(&s, data, size, 50 * KIB));
	CHECK(buffered_file_serializer_close(&s) == ENOSPC);
	free(data);
}

static void quiet_log(int level, const char *format, va_list args, void *param)
{
	(void)param;
	if (level <= LOG_WARNING) {
		printf("    log: ");
		vprintf(format, args);
		printf("\n");
	}
}

/* with an argument: only the tests whose name contains it */
int main(int argc, char **argv)
{
	const char *only = argc > 1 ? argv[1] : "";

	base_set_log_handler(quiet_log, NULL);
	alarm(100); /* a hang is a failure, not a stuck CI job */

#define RUN(test)                              \
	do {                                   \
		if (strstr(#test, only)) {     \
			printf("%s\n", #test); \
			fflush(stdout);        \
			test;                  \
		}                              \
	} while (0)

	RUN(cannot_open());
	RUN(healthy_disk());
	RUN(write_error_midway(EIO));
	RUN(write_error_midway(ENOSPC));
	RUN(error_wakes_waiting_writer());
	RUN(disk_never_answers());
	RUN(disk_stops_answering_at_close());
	RUN(slow_disk_is_waited_for());
	RUN(error_at_close());

	printf("%d checks, %d failures\n", checks, failures);
	return failures ? 1 : 0;
}
