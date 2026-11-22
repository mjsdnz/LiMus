# 生成 LiMus 应用图标（多尺寸 ICO + PNG）
# 设计：深色圆角底 + accent 渐变（#2F6BFF→#5E3EE0）均衡器柱 + 播放三角
from PIL import Image, ImageDraw, ImageFilter
import os

S = 1024
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 渐变背景（垂直方向插值）
top = (0x2F, 0x6B, 0xFF)
bot = (0x5E, 0x3E, 0xE0)
grad = Image.new('RGB', (S, S))
g = ImageDraw.Draw(grad)
for y in range(S):
    t = y / (S - 1)
    r = int(top[0] + (bot[0] - top[0]) * t)
    gg = int(top[1] + (bot[1] - top[1]) * t)
    b = int(top[2] + (bot[2] - top[2]) * t)
    g.line([(0, y), (S, y)], fill=(r, gg, b))

# 圆角遮罩
mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=255)
img.paste(grad, (0, 0), mask)

# 内层深色玻璃底（让柱状更突出）
inner = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(inner).rounded_rectangle(
    [int(S * 0.075)] * 2 + [int(S * 0.925)] * 2, radius=int(S * 0.17),
    fill=(10, 11, 16, 235))
img = Image.alpha_composite(img, inner)
d = ImageDraw.Draw(img)

# 均衡器柱（居中，两侧对称，白→浅蓝渐变体感）
bars = [(0.30, 0.52), (0.43, 0.34), (0.56, 0.24), (0.69, 0.42)]
bw = int(S * 0.075)
for i, (x, h) in enumerate(bars):
    cx = int(S * x)
    top_y = int(S * (0.5 - h / 2 + 0.02))
    bot_y = int(S * (0.5 + h / 2 + 0.02))
    shade = 255 - i * 18
    col = (min(shade, 255), min(shade, 250 + i * 5), 255, 255)
    d.rounded_rectangle([cx - bw // 2, top_y, cx + bw // 2, bot_y], radius=bw // 2, fill=col)

# 底部播放三角点缀（accent bili 粉）
tri = [(0.44, 0.78), (0.56, 0.845), (0.44, 0.91)]
pts = [(int(S * x), int(S * y)) for x, y in tri]
d.polygon(pts, fill=(0xFB, 0x72, 0x99, 255))

# 轻微外发光
glow = img.filter(ImageFilter.GaussianBlur(S * 0.02))
img = Image.alpha_composite(Image.new('RGBA', (S, S), (0, 0, 0, 0)), glow)
img = Image.alpha_composite(img, Image.new('RGBA', (S, S), (0, 0, 0, 0)))

out_dir = r'D:\workspace\limus\build'
os.makedirs(out_dir, exist_ok=True)
img.save(os.path.join(out_dir, 'icon-1024.png'))
img.resize((512, 512), Image.LANCZOS).save(os.path.join(out_dir, 'icon-512.png'))
img.resize((256, 256), Image.LANCZOS).save(os.path.join(out_dir, 'icon-256.png'))
sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
img.save(os.path.join(out_dir, 'icon.ico'), format='ICO', sizes=sizes)
print('icons written:', os.listdir(out_dir))
