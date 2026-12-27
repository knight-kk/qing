package uisrv

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"strings"

	"github.com/makiuchi-d/gozxing"
	"github.com/makiuchi-d/gozxing/qrcode"
)

type qrDecodeReq struct {
	ImageB64 string `json:"imageB64"`
}

// handleQRDecode 接收 Base64/DataURL 图片并离线解码二维码内容。
func (a *Server) handleQRDecode(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	var in qrDecodeReq
	if !decodeJSONBody(w, r, 16<<20, &in) {
		return
	}
	text, format, err := decodeQRFromBase64(in.ImageB64)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"text":   text,
		"format": format,
	})
}

func decodeQRFromBase64(raw string) (string, string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", "", qrErr("empty image data")
	}
	if idx := strings.Index(s, ","); idx >= 0 && strings.HasPrefix(s[:idx], "data:") {
		s = s[idx+1:]
	}
	data, err := base64.StdEncoding.DecodeString(strings.NewReplacer("\r", "", "\n", "", " ", "").Replace(s))
	if err != nil {
		return "", "", qrErr("invalid base64 image: " + err.Error())
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", "", qrErr("unsupported or corrupt image: " + err.Error())
	}
	text, format, err := decodeQRImage(img)
	if err != nil {
		return "", "", err
	}
	return text, format, nil
}

type qrDecodeError string

func (e qrDecodeError) Error() string { return string(e) }

func qrErr(msg string) error { return qrDecodeError(msg) }

func decodeQRImage(img image.Image) (string, string, error) {
	reader := qrcode.NewQRCodeReader()
	hints := map[gozxing.DecodeHintType]interface{}{
		gozxing.DecodeHintType_TRY_HARDER: true,
	}
	tryDecode := func(src image.Image) (*gozxing.Result, error) {
		bmp, err := gozxing.NewBinaryBitmapFromImage(src)
		if err != nil {
			return nil, err
		}
		return reader.Decode(bmp, hints)
	}
	if res, err := tryDecode(img); err == nil && res != nil {
		return res.GetText(), res.GetBarcodeFormat().String(), nil
	}
	// 深色截图或反色二维码回退：先做灰度反色再重试一次。
	inv := invertGray(img)
	if res, err := tryDecode(inv); err == nil && res != nil {
		return res.GetText(), res.GetBarcodeFormat().String(), nil
	}
	return "", "", qrErr("no QR code detected in image")
}

func invertGray(src image.Image) *image.Gray {
	b := src.Bounds()
	dst := image.NewGray(b)
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			g := color.GrayModel.Convert(src.At(x, y)).(color.Gray)
			dst.SetGray(x, y, color.Gray{Y: 255 - g.Y})
		}
	}
	return dst
}
