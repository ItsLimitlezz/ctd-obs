/* Decodes the first picture of each clip in software and prints what OBS would be told about it. See the .sh. */
#include "picture-format.h"

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>

#include <stdio.h>

static bool first_picture(const char *path, AVFrame *picture)
{
	AVFormatContext *format = NULL;
	AVCodecContext *codec = NULL;
	AVPacket *packet = av_packet_alloc();
	const AVCodec *decoder = NULL;
	bool got = false;
	if (packet && avformat_open_input(&format, path, NULL, NULL) == 0 &&
	    avformat_find_stream_info(format, NULL) >= 0) {
		const int index = av_find_best_stream(format, AVMEDIA_TYPE_VIDEO, -1, -1, &decoder, 0);
		codec = index >= 0 ? avcodec_alloc_context3(decoder) : NULL;
		if (codec && avcodec_parameters_to_context(codec, format->streams[index]->codecpar) >= 0 &&
		    avcodec_open2(codec, decoder, NULL) == 0) {
			while (!got) {
				const int read = av_read_frame(format, packet);
				if (read >= 0 && packet->stream_index == index)
					avcodec_send_packet(codec, packet);
				else if (read < 0)
					avcodec_send_packet(codec, NULL);
				av_packet_unref(packet);
				got = avcodec_receive_frame(codec, picture) == 0;
				if (read < 0)
					break;
			}
		}
	}
	avcodec_free_context(&codec);
	avformat_close_input(&format);
	av_packet_free(&packet);
	return got;
}

int main(int argc, char **argv)
{
	static const char *const spaces[] = {"default", "601", "709", "srgb", "pq", "hlg"};
	static const char *const curves[] = {"default", "srgb", "pq", "hlg"};
	for (int i = 1; i < argc; i++) {
		AVFrame *picture = av_frame_alloc();
		struct ctd_picture_format is = {0};
		if (!picture || !first_picture(argv[i], picture)) {
			printf("no picture\n");
		} else {
			const bool shown = ctd_picture_format(picture, &is);
			printf("%s format=%s space=%s trc=%s nits=%u\n", shown ? "shown" : "refused",
			       get_video_format_name(is.format), spaces[is.space], curves[is.trc], is.max_luminance);
		}
		av_frame_free(&picture);
	}
	return 0;
}
