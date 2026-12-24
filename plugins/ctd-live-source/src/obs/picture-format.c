#include "picture-format.h"

#include <libavutil/mastering_display_metadata.h>
#include <libavutil/pixfmt.h>
#include <libavutil/rational.h>

static enum video_format obs_format_from_av(enum AVPixelFormat format)
{
	switch (format) {
	case AV_PIX_FMT_YUV420P:
	case AV_PIX_FMT_YUVJ420P:
		return VIDEO_FORMAT_I420;
	case AV_PIX_FMT_NV12:
		return VIDEO_FORMAT_NV12;
	case AV_PIX_FMT_P010LE: /* 10-bit from the graphics card */
		return VIDEO_FORMAT_P010;
	case AV_PIX_FMT_YUV420P10LE: /* 10-bit decoded in software */
		return VIDEO_FORMAT_I010;
	case AV_PIX_FMT_YUV422P:
	case AV_PIX_FMT_YUVJ422P:
		return VIDEO_FORMAT_I422;
	case AV_PIX_FMT_YUV422P10LE:
		return VIDEO_FORMAT_I210;
	case AV_PIX_FMT_YUV444P:
	case AV_PIX_FMT_YUVJ444P:
		return VIDEO_FORMAT_I444;
	case AV_PIX_FMT_YUV444P12LE:
		return VIDEO_FORMAT_I412;
	case AV_PIX_FMT_BGRA:
		return VIDEO_FORMAT_BGRA;
	default:
		return VIDEO_FORMAT_NONE;
	}
}

static uint16_t nits(double value)
{
	return value >= 65535.0 ? 65535 : value > 0.0 ? (uint16_t)(value + 0.5) : 0;
}

static uint16_t max_luminance(const AVFrame *picture)
{
	const AVFrameSideData *side = av_frame_get_side_data(picture, AV_FRAME_DATA_CONTENT_LIGHT_LEVEL);
	if (side && side->size >= sizeof(AVContentLightMetadata)) {
		const AVContentLightMetadata *light = (const AVContentLightMetadata *)side->data;
		if (light->MaxCLL)
			return nits(light->MaxCLL);
	}
	side = av_frame_get_side_data(picture, AV_FRAME_DATA_MASTERING_DISPLAY_METADATA);
	if (side && side->size >= sizeof(AVMasteringDisplayMetadata)) {
		const AVMasteringDisplayMetadata *display = (const AVMasteringDisplayMetadata *)side->data;
		if (display->has_luminance && display->max_luminance.den)
			return nits(av_q2d(display->max_luminance));
	}
	return 0;
}

bool ctd_picture_format(const AVFrame *picture, struct ctd_picture_format *out)
{
	out->format = obs_format_from_av((enum AVPixelFormat)picture->format);
	out->space = VIDEO_CS_DEFAULT;
	out->trc = VIDEO_TRC_DEFAULT;
	out->max_luminance = 0;

	const bool hlg = picture->color_trc == AVCOL_TRC_ARIB_STD_B67;
	const bool pq = picture->color_trc == AVCOL_TRC_SMPTE2084;
	const bool bt2020 = picture->colorspace == AVCOL_SPC_BT2020_NCL ||
			    (picture->colorspace == AVCOL_SPC_UNSPECIFIED &&
			     (picture->color_primaries == AVCOL_PRI_BT2020 || hlg || pq));
	if (bt2020) /* the same matrix for both */
		out->space = hlg ? VIDEO_CS_2100_HLG : VIDEO_CS_2100_PQ;
	if (hlg || pq) {
		out->trc = hlg ? VIDEO_TRC_HLG : VIDEO_TRC_PQ;
		out->max_luminance = max_luminance(picture);
	}
	return out->format != VIDEO_FORMAT_NONE;
}
