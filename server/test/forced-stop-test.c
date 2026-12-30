/* CTD OBS: a forced stop of a stream output always ends (CTD-CHANGES.md, "A stopped stream can always start again").
 *
 * libobs resets an output's stopping_event for every stop and waits for it before the next start and before the output
 * is destroyed. The SRT/RIST output only signalled "stop" while it was running, so after a forced stop of one that had
 * stopped already, or never connected, that wait never ended. Here an output that was never started is told to stop, and
 * is then released: with the bug, the release hangs every time.
 *
 * Built and run against a server image's own libobs and modules by server/test/forced-stop-test.sh. */
#define _GNU_SOURCE /* pthread_timedjoin_np */
#include <obs.h>

#include <pthread.h>
#include <stdio.h>
#include <time.h>
#include <unistd.h>

static volatile int stops;

static void on_stop(void *param, calldata_t *cd)
{
	(void)param;
	(void)cd;
	__sync_fetch_and_add(&stops, 1);
}

static void *release(void *output)
{
	obs_output_release(output);
	return NULL;
}

/* forced: how often it is told to stop before it is released. Returns false when it fails. */
static bool check(const char *id, int forced)
{
	obs_output_t *output = obs_output_create(id, "forced stop test", NULL, NULL);
	if (!output || !obs_obj_get_data(output)) {
		printf("FAIL %s: the output can't be made\n", id);
		return false;
	}
	stops = 0;
	signal_handler_connect(obs_output_get_signal_handler(output), "stop", on_stop, NULL);
	for (int i = 0; i < forced; i++)
		obs_output_force_stop(output);

	pthread_t thread;
	struct timespec end;
	clock_gettime(CLOCK_REALTIME, &end);
	end.tv_sec += 10;
	pthread_create(&thread, NULL, release, output);
	if (pthread_timedjoin_np(thread, NULL, &end) != 0) {
		printf("FAIL %s: told to stop %d time(s), its stop never ended (still waiting after 10 s)\n", id, forced);
		return false;
	}
	/* every stop asked for is answered with one "stop"; releasing it adds none */
	if (stops != forced) {
		printf("FAIL %s: told to stop %d time(s), \"stop\" was signalled %d time(s)\n", id, forced, stops);
		return false;
	}
	printf("ok   %s: told to stop %d time(s), released, \"stop\" signalled %d time(s)\n", id, forced, stops);
	return true;
}

/* forced-stop-test <module.so> <output id> */
int main(int argc, char **argv)
{
	setvbuf(stdout, NULL, _IOLBF, 0);
	if (argc != 3 || !obs_startup("en-US", NULL, NULL))
		return 2;
	obs_module_t *module = NULL;
	if (obs_open_module(&module, argv[1], NULL) != MODULE_SUCCESS || !obs_init_module(module)) {
		printf("FAIL %s can't be loaded\n", argv[1]);
		return 2;
	}
	bool ok = true;
	for (int forced = 0; ok && forced < 3; forced++)
		ok = check(argv[2], forced);
	fflush(stdout);
	_exit(ok ? 0 : 1); /* a stuck output can't be cleaned up */
}
