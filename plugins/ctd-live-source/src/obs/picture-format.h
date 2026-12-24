/*
 * What OBS needs to know to show one of the engine's pictures: the pixel format, and for HDR and BT.2020 video the
 * colours, as OBS's own media source passes them on (shared/media-playback/media-playback/media.c). Used by the CTD
 * Live and the CTD Relay Feed source.
 *
 * Phones send 10-bit H.265 when HDR is on. A graphics card hands that over as P010, the software decoder as
 * YUV420P10: both are shown, as HLG or PQ when the camera says so. Ordinary video keeps OBS's default (BT.709).
 */
#pragma once

#include <libavutil/frame.h>
#include <media-io/video-io.h>

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

struct ctd_picture_format {
	enum video_format format;
	enum video_colorspace space;
	enum video_trc trc;
	uint16_t max_luminance; /* nits, 0 when the video doesn't say */
};

/* False when OBS can't show the picture's pixel format; out->format is VIDEO_FORMAT_NONE then. */
bool ctd_picture_format(const AVFrame *picture, struct ctd_picture_format *out);

#ifdef __cplusplus
}
#endif
