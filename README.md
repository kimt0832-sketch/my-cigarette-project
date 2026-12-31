# Mô phỏng Điếu Thuốc 3D

Ứng dụng web mô phỏng điếu thuốc lá 3D bằng Three.js (`0.187.0`, `WebGPURenderer` + TSL Node Materials, ES Modules tĩnh, 100% thủ tục — không cần bước build, không dùng sprite sheet hay thư viện hạt ngoài).

## 1. Cách chạy & kiểm thử

### Chạy cục bộ
1. Tại thư mục gốc dự án, chạy:
   ```bash
   python dev_server.py
   ```
   *(Phục vụ tại `http://127.0.0.1:8000` với `Cache-Control: no-store` và endpoint `/api/save-settings` cho nút **Lưu JSON**).*
   - Dự phòng nếu chỉ xem tĩnh: `python -m http.server 8000 --bind 127.0.0.1`.
2. Mở trình duyệt vào `http://127.0.0.1:8000`.
3. Chọn chế độ đồ họa qua tham số URL (tùy chọn):
   - `?api=auto` (mặc định): tự động ưu tiên **WebGPU** → **WebGL2** → **Canvas 2D Fallback**.
   - `?api=webgpu`: ưu tiên WebGPU gốc (tự rơi về WebGL2 nếu thiết bị không hỗ trợ).
   - `?api=webgl2`: ép chạy WebGL2 qua `WebGPURenderer({ forceWebGL: true })`.
   - `?api=2d`: chạy trực tiếp chế độ **Canvas 2D Fallback** siêu nhẹ.

### Kiểm tra cú pháp & Unit Tests
```bash
node --check main.js config.js cigarette.js smoke.js sparks.js ash.js match.js scorch.js ashtray.js environment.js renderer-factory.js fallback2d.js tests/vfx.test.mjs
node tests/vfx.test.mjs
```

## 2. Tính năng hiện có

- **Đa nền tảng đồ họa & tự phục hồi (`renderer-factory.js`, `fallback2d.js`, `main.js`)**:
  - Tự động dò và chuyển cấp **WebGPU (WGSL)** → **WebGL2 (GLSL, thử lại tắt AA nếu lỗi)** → **Canvas 2D Fallback** tương tác đầy đủ.
  - Tự nhận diện GPU phần mềm (`SwiftShader` / `llvmpipe` / `Basic Render`) để tự động hạ DPR tối đa `1.0`, giảm shadow map & texture bàn gỗ xuống `512×512`, và giới hạn bước raymarch lửa (`setQualityTier('software')`).
  - Lắng nghe `webglcontextlost` / `webglcontextrestored` / `onDeviceLost`, hiển thị thanh trạng thái `#gpu-status-banner` và nút chuyển nhanh sang WebGL2 / Canvas 2D khi mất kết nối thiết bị GPU.
- **Lửa diêm volumetric 3D & cháy liên tục (`match.js`)**: Raymarching 3D TSL 4 vùng vật lý (khe dập nhiệt, lõi tối pyrolysis, lớp bao xanh lam `CH*/C2*` blend mượt sang thân muội vàng-cam Planckian, đầu lửa curl-turbulence), tia nổ micro-streak đen-vàng và cổ gỗ cháy đen phát hồng; que diêm tiếp tục cháy ổn định cạnh gạt tàn sau khi châm xong.
- **Cháy xém toàn thân điếu nhớ vị trí & TSL override (`scorch.js`)**: Ghi đè vật liệu điếu thuốc sang TSL `MeshStandardNodeMaterial` mà không sửa `cigarette.js`, đồng bộ texture GLB bất đồng bộ và ghi nhớ vĩnh viễn từng vết cháy xém theo tọa độ cục bộ trên toàn thân giấy, đầu lọc (`barrelTex`) và mặt sợi thuốc (`tipTex`), kèm phát sáng nhiệt cục bộ nguội dần khi đưa diêm ra xa.
- **Chống xuyên vật lý (`match.js`, `main.js`)**: Bộ giải khoảng cách đoạn thẳng giữ đầu diêm và thân que diêm trượt bên ngoài thân điếu thuốc, gạt tàn gốm và mặt bàn gỗ óc chó.
- **Zoom macro sâu (`main.js`, `match.js`)**: Camera cho phép tiến sát (`near = 0.04`, `minDistance = 1.15`, bật pan), tự động nâng độ phân giải render target lửa (lên `1.0×`) và số bước raymarch (`18 → 36`) khi zoom gần.
- **Tia lửa GPU thuần thủ tục (`sparks.js`)**: `InstancedBufferGeometry` + TSL `MeshBasicNodeMaterial` 1 draw call (không `three.quarks`, không sprite sheet), kéo giãn vệt theo vận tốc 3D, nguội theo bức xạ vật đen, tách nhánh giữa không trung, bật nảy trên gạt tàn/mặt bàn và nhấp nháy tàn carbon.
- **Khói đa luồng curl-flowmap (`smoke.js`)**: `InstancedBufferGeometry` quad billboard + TSL (loại bỏ giới hạn điểm 1px trên WebGPU), 5–8 luồng khói từ bề mặt than với pha bất quy tắc, đáp ứng mức Oxy và gió ngược/gió ngang, tránh xuyên thân điếu bằng capsule collider.
- **Tàn rơi tích lũy & bối cảnh (`ash.js`, `ashtray.js`, `environment.js`)**: 4 hình dạng tàn gãy hữu cơ dùng TSL `MeshStandardNodeMaterial` đồng bộ shader đầu tàn của điếu thuốc, rơi xuống và tích lũy lâu dài thành đống tro bột + mảnh tàn trong gạt tàn gốm đá đặt trên mặt bàn gỗ óc chó giữa gian phòng đèn ấm (IBL `HalfFloatType` tự fallback sang `RGBA8` trên driver hạn chế).

## 3. Hướng dẫn thao tác

- **Camera**: Kéo chuột trái trên nền để xoay, cuộn chuột để zoom (hỗ trợ zoom macro rất sát ngọn lửa/đầu thuốc), kéo chuột phải (hoặc giữ `Shift` + chuột trái) để pan.
- **Kéo que diêm**: Kéo trực tiếp vào que diêm hoặc ngọn lửa để đưa tới đầu thuốc, thân giấy hoặc đầu lọc. Ở góc nhìn 3/4 mặc định, mặt phẳng kéo tự căn theo trục dọc điếu thuốc để trượt sát toàn thân điếu dễ dàng; que diêm vẫn kéo tự do được sau khi điếu đã cháy.
- **Châm nhanh**: Giữ phím `Space` hoặc nhấn giữ nút **Kéo diêm hoặc giữ Space** ở thanh HUD phía dưới để tự đưa que diêm vào châm điếu.
- **Kéo điếu thuốc**: Kéo trực tiếp vào thân điếu thuốc để di chuyển vị trí trong không gian 3D.
- **Các nút thao tác trên bảng `ĐIỀU KHIỂN MÔ PHỎNG`**:
  - **Gạt tàn**: Gạt tàn thủ công (chỉ kích hoạt khi điếu đang cháy), tạo đợt tàn gãy kèm chùm tia lửa.
  - **Châm điếu mới**: Đặt lại điếu nguyên vẹn ở trạng thái chưa châm, xóa toàn bộ vết cháy xém, đưa que diêm về cạnh gạt tàn (giữ nguyên đống tro đã tích lũy trong gạt tàn).
  - **Dọn gạt tàn**: Dọn sạch toàn bộ mảnh tàn và lớp tro bột trong gạt tàn.
  - **Lưu JSON**: Lưu cấu hình hiện tại vào trình duyệt và ghi `smoke-settings.json` (khi chạy `dev_server.py`) hoặc tải file JSON về máy (trên host tĩnh).
  - **Copy link cấu hình**: Mã hóa cấu hình hiện tại thành URL `#s=...` để chia sẻ và sao chép vào clipboard.
  - **Khôi phục mặc định**: Xóa cấu hình cục bộ/URL hash và khôi phục tham số gốc.

## 4. Giải thích các chỉ số `lil-gui`

### Thư mục `Điếu thuốc`
| Chỉ số | Dải giá trị | Tác động |
|---|---|---|
| **Độ sáng Than** | `0 – 5` (bước `0.1`) | Cường độ phát sáng đỏ-cam của đầu than đang cháy (kết hợp cùng mức Oxy và trạng thái châm). |
| **Tốc độ cháy** | `0 – 1.5` (bước `0.01`) | Tốc độ rút ngắn thân điếu và nhịp tự rụng tàn (`0` = tạm dừng cháy). |
| **Mức Oxy (O₂)** | `0 – 2` (bước `0.05`) | Mức cung cấp oxy cho phản ứng cháy (`0` dập tắt phát sáng than, ngừng sinh khói mới và tia lửa; tăng cao làm than rực và khói/tia lửa mạnh hơn). |
| **Thuốc đung đưa** | Bật / Tắt | Tự động lắc nhẹ điếu thuốc theo quỹ đạo hình sin khi không kéo chuột. |

### Thư mục `Hệ thống Khói` (mỗi chỉ số có cặp `Min – Max` để khói biến thiên tự nhiên)
| Chỉ số | Dải giá trị | Tác động |
|---|---|---|
| **Mật độ** | `0 – 2000` (bước `10`) | Số hạt khói hoạt động mục tiêu, dao động hữu cơ trong khoảng `[Min, Max]`. |
| **Bán kính** | `0.05 – 2.00` (bước `0.01`) | Độ to/nở của từng dải khói. |
| **Độ mờ** | `0.05 – 2.00` (bước `0.05`) | Độ đậm đặc quang học của làn khói. |
| **Khoảng cách** | `0 – 0.60` (bước `0.01`) | Độ phân tán vị trí phát hạt quanh vùng đầu than/tàn. |

### Thư mục `Gió`
| Chỉ số | Dải giá trị | Tác động |
|---|---|---|
| **Sức gió** | `0 – 2` (bước `0.05`) | Cường độ gió thổi vào khói, tia lửa, tàn rơi và độ nghiêng ngọn lửa diêm; gió thổi mạnh còn quạt than cháy rực hơn. |
| **Hướng thổi (°)** | `0 – 360°` (bước `5°`) | Hướng gió chủ đạo trên mặt phẳng XZ (`0° = +X` thổi ra xa đầu than, `90° = +Z`, `180° = -X` gió ngược quạt thẳng vào mặt than, `270° = -Z`). |
| **Độ lệch (°)** | `0 – 180°` (bước `5°`) | Biên độ dao động quanh hướng chủ đạo (`0°` = cố định một hướng, `180°` = đổi hướng ngẫu nhiên toàn vòng `360°`). |
| **Đổi hướng (s)** | `1 – 30s` (bước `0.5s`, `Min – Max`) | Khoảng thời gian giữa các lần gió đổi hướng và cường độ mới. |

### Thư mục `Đồ hoạ`
| Chỉ số | Giá trị | Tác động |
|---|---|---|
| **API** | Chỉ đọc | Hiển thị backend đang chạy thực tế (`WebGPU`, `WebGL2`, hoặc `Canvas 2D`). |
| **GPU** | Chỉ đọc | Tên bộ xử lý đồ họa được phát hiện (hoặc `HTML5 Canvas 2D`). |
| **Chọn API** | `Auto`, `WebGPU`, `WebGL2`, `Canvas 2D` | Cập nhật tham số `?api=...` và tải lại trang ở backend đã chọn. |
