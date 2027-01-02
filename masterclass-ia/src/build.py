"""Assemble les pages autonomes : python3 build.py"""
import base64, pathlib
d = pathlib.Path(__file__).resolve().parent
r = lambda n: (d / n).read_text(encoding="utf-8")
b = lambda n, m: f"data:{m};base64," + base64.b64encode((d / n).read_bytes()).decode()
base = (r("shell.html").replace("__CSS__", r("style.css").replace("__FONT__", b("montserrat.woff2", "font/woff2")))
        .replace("__GSAP__", r("gsap.min.js")).replace("__SLIDES__", r("slides.js")).replace("__ENGINE__", r("engine.js"))
        .replace("__HOST__", b("host.jpg", "image/jpeg")).replace("__LOGO__", b("logo.png", "image/png")))
for name, view in {"index.html": "", "desktop.html": "window.__VIEW='desktop'", "mobile.html": "window.__VIEW='mobile'"}.items():
    (d.parent / name).write_text(base.replace("__VIEWJS__", view), encoding="utf-8")
    print(name, len(base) // 1024, "Ko")
