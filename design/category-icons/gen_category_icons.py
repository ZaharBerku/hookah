# Generates the Hookah Store category icon set (design/category-icons/svg). Python 3 stdlib only.
# One family: 64x64, outline #1A1A1A 2.5 round, fills orange/grey/white/dark, white highlight.
O="#F57906"; O2="#D96A05"; O3="#B85A04"; L="#E6E6E6"; W="#FFFFFF"; K="#3A3A3A"; K2="#2B2B2B"; K3="#4A4A4A"; G="#A6A6A6"; ICE="#BFE3F7"; D="#1A1A1A"
S=f'stroke="{D}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"'
def f(c): return f'fill="{c}" {S}'
def P(d,c): return f'<path d="{d}" {f(c)}/>'
def line(d,w=2.5,c=D): return f'<path d="{d}" stroke="{c}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
def HL(d): return f'<path d="{d}" stroke="#fff" stroke-width="2.2" stroke-linecap="round" fill="none" opacity=".85"/>'
def tube(d,c=O,w=5.5): return line(d,w)+line(d,w-3.5,c)
def R(x,y,w,h,c,rx=0): return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" {f(c)}/>'
def C(cx,cy,r,c): return f'<circle cx="{cx}" cy="{cy}" r="{r}" {f(c)}/>'
def E(cx,cy,rx,ry,c): return f'<ellipse cx="{cx}" cy="{cy}" rx="{rx}" ry="{ry}" {f(c)}/>'
def g(t,body): return f'<g transform="{t}">{body}</g>'
def cube(cx,cy,top=K3,left=K,right=K2):
    pts=lambda a:" ".join(f"{x},{y}" for x,y in a)
    return (f'<polygon points="{pts([(cx-11,cy),(cx,cy+5.5),(cx,cy+15.5),(cx-11,cy+10)])}" {f(left)}/>'
            f'<polygon points="{pts([(cx,cy+5.5),(cx+11,cy),(cx+11,cy+10),(cx,cy+15.5)])}" {f(right)}/>'
            f'<polygon points="{pts([(cx,cy-5.5),(cx+11,cy),(cx,cy+5.5),(cx-11,cy)])}" {f(top)}/>')
def smoke(xs,y,c=G): return line(" ".join(f"M{x} {y}c-2-2.5 2-4 0-7" for x in xs),2.5,c)
def heat(xs,y): return smoke(xs,y,O)

I={}

# ---------- bowls ----------
def bowl_body(fill=O, stripes=True):
    s = P("M12 9h40l-5 10H17z",fill)
    s += E(32,9,20,3.5,L)
    s += R(24,19,16,29,fill)
    if stripes: s += line("M24 25.5h16M24 31.5h16M24 37.5h16M24 43.5h16",1.8)
    s += P("M21 48h22l3 9H18z",fill)
    s += HL("M27 23v20")
    return s
I["chasha"]=bowl_body()
I["bowl-clay"]=(P("M12 9h40l-6 9H18z",O)+E(32,9,20,3.5,L)
  +P("M25 18h14v8c6 3 10 9 10 17 0 7-7 13-17 13S15 50 15 43c0-8 4-14 10-17z",O)
  +line("M16.5 38c6 3 25 3 31 0M15.6 45c6 3.5 27 3.5 32.8 0",1.8)+line("M25 23h14",1.8)+HL("M21 34c-2 2-3 4-3.5 7"))
I["bowl-electronic"]=(P("M12 11h40l-5 10H17z",L)+E(32,11,20,3.5,W)
  +R(23,21,18,26,G,0)+P("M34.5 24.5l-6.5 9.5h5.5l-3 9 7.5-11.5H32l3-7z",O)
  +P("M19 47h26l3 10H16z",K)+line("M47 52c6 0 9 2 9 6",2.5)+R(51,56,8,4.5,L,1.5)
  +line("M26 6c-1.5-1.5 1.5-2.5 0-4M32 6c-1.5-1.5 1.5-2.5 0-4M38 6c-1.5-1.5 1.5-2.5 0-4",2.2,O))
I["bowl-silicone"]=(P("M12 9h40l-5 10H17z",O)+E(32,9,20,3.5,L)
  +P("M24 19h16c0 5-3 8-3 14s3 9 3 15H24c0-6 3-9 3-15s-3-9-3-14z",O)
  +P("M20 48h24l3 9H17z",O)
  +line("M14 30c-3 3-3 7 0 10M50 30c3 3 3 7 0 10M9 27c-5 5-5 11 0 16M55 27c5 5 5 11 0 16",2.5,O)
  +HL("M28 23c1 3 1 6 0 9"))

# ---------- kalaud ----------
I["kalaudi"]=(P("M10 34v9c0 5.5 10 10 22 10s22-4.5 22-10v-9",O)+E(32,34,22,9,L)
  +E(21,34,3,1.6,K)+E(43,34,3,1.6,K)+E(32,29.5,3,1.4,K)+E(32,38.5,3,1.6,K)
  +R(29,16,6,15,O,1.5)+R(22,10,20,7,K,3.5)+HL("M14 44c1 3 4 5 7 6"))

# ---------- flasks ----------
def flask(neck=""):
    s = (P("M27 24c0 4-15 9-15 21 0 8 9 13 20 13s20-5 20-13c0-12-15-17-15-21z",L)
         + P("M13 44h38c.6 1 1 1.5 1 2.5 0 7-9 11.5-20 11.5s-20-4.5-20-11.5c0-1 .4-1.5 1-2.5z",O)
         + R(27,9,10,15,L) + R(24,5,16,5,O,1.5) + HL("M21 34c-2 2-3 4-3.5 6"))
    return s+neck
I["kolbi"]=flask()
I["flask-seal"]=flask(R(25,14,14,6,O,2)+line("M28 14v6M32 14v6M36 14v6",1.6))
I["flask-thread"]=flask(line("M27 12l10-2M27 16l10-2M27 20l10-2",1.8)+line("M44 8c5 1 7 5 6 9",2.5,D)+P("M47.5 15.5l2.5 3 2.5-3.5",W))

# ---------- hose ----------
def hose(extra=""):
    return (tube("M16 22c0 22 10 32 27 30 12-1.5 15-17 4-21-9-3.5-16 3-13 10",O,7.5)
      + R(10,4,12,19,L,3.5) + R(10,11,12,4.5,O,0) + R(34,38,9,7,L,2) + extra)
I["shlangi"]=hose()
I["hose-cooler"]=(tube("M12 50c0-14 7-21 17-21",O,7.5)+tube("M45 29c7 0 10-6 10-13",O,7.5)
  +R(28,19,18,20,ICE,5)+line("M37 23v12M32 26l10 6M42 26l-10 6",2)
  +R(49,4,12,13,L,3.5)+R(6,48,12,10,L,2.5))

# ---------- mouthpieces ----------
def mouth(extra=""):
    return g("rotate(-35 32 32)", R(5,28.5,11,7,L,3.5)+P("M16 26.5L44 23.5v17l-28-3z",O)+R(44,21.5,5,21,K,1.5)+R(49,24.5,10,15,L,2)+HL("M21 29.5l16-2")+extra)
I["mundshtuki"]=mouth()
I["mouthpiece-cooler"]=g("rotate(-35 32 32)", R(3,28.5,10,7,L,3.5)+P("M13 26.5l12-1.5v14l-12-1z",O)+R(25,22,16,20,ICE,4)
   +line("M33 26v12M28.5 28.5l9 7M37.5 28.5l-9 7",1.8)+P("M41 25l10 1v12l-10 1z",O)+R(51,25,8,14,L,2))
I["personalni-mundshtuki"]=(g("rotate(-35 32 32)",R(4,26,14,12,L,5)+P("M18 24l24-2v20l-24-2z",O)+R(42,21,8,22,K,2)+HL("M23 28l14-1.2"))
   +line("M45 39c9 4 12 13 6 18-4.5 4-13 2-17-3",2.5)+C(33,52,3,O))

# ---------- tongs ----------
I["shhipczi"]=g("rotate(-38 32 32)", tube("M50 29L13 20",O,9)+tube("M50 35L13 44",O,9)+line("M13 20L5 18.5M13 44L5 45.5",4,D)+line("M13 20L5 18.5M13 44L5 45.5",1.5,L)+C(52,32,6.5,L)+C(52,32,2,K)+HL("M24 25.5l14 2.5"))

# ---------- grommet ----------
I["ushhilnyuvachi"]=(P("M20 18L14 49a18 5.5 0 0 0 36 0L44 18z",O)+line("M17.3 29a14.7 4.5 0 0 0 29.4 0M15.6 39a16.4 5 0 0 0 32.8 0",2.2)
  +E(32,18,12,4,L)+E(32,18,6,2,K)+HL("M20 26l-2 12"))

# ---------- tray ----------
I["tarilki"]=(P("M5 34v5c0 7 12 12.5 27 12.5S59 46 59 39v-5",O)+E(32,34,27,11.5,O)+E(32,33,20,7.5,L)+E(32,33,6,2.4,W)+HL("M11 40c3 3 8 5 13 6"))

# ---------- coal basket ----------
I["koshyky-dlia-vuhillia"]=(line("M17 28C17 9 47 9 47 28",2.5)+R(27,8,10,5,O,2.5)
  +cube(25,22)+cube(39,22)
  +P("M12 30h40l-6 21H18z",O)+R(9,27,46,5,L,2.5)
  +C(23,40,2,K)+C(32,40,2,K)+C(41,40,2,K)+C(27.5,46,1.8,K)+C(36.5,46,1.8,K)
  +R(19,51,6,5,K,1)+R(39,51,6,5,K,1))

# ---------- coal starter ----------
I["rozpaliuvachi-dlia-vuhillia"]=(heat([24,32,40],17)
  +R(10,28,40,24,O,3)+R(8,23,44,6,L,2)+line("M14 26h32",1.6,K)
  +C(20,40,4.5,L)+line("M20 40l2-2",2)+line("M30 36h14M30 41h14M30 46h14",1.8)
  +R(13,52,6,4,K,1)+R(41,52,6,4,K,1)+line("M50 44c6 0 8 4 8 9",2.5)+R(54.5,52,7,6,L,1.5)
  +HL("M14 33v14"))

# ---------- brushes ----------
def brush(x,y0):
    s=line(f"M{x} {y0}v12",2.5)
    s+=R(x-6.5,y0+12,13,21,K,4)+line(f"M{x-6.5} {y0+17}h13M{x-6.5} {y0+22.5}h13M{x-6.5} {y0+28}h13",1.4,G)
    s+=R(x-4,y0+33,8,17,O,4)+HL(f"M{x-1} {y0+36}v7")
    return s
I["shchitky-ta-ochyshchuvachi"]=brush(22,4)+brush(42,9)

# ---------- bag ----------
I["sumky-dlia-kalianu"]=(line("M23 22v-5a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v5",5.5)+line("M23 22v-5a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v5",2,O)
  +R(6,21,52,34,O,8)+line("M10 29h44",2.2,K)+'<path d="M12 29h40" stroke="#fff" stroke-width="1.6" stroke-dasharray="3 2.5"/>'
  +R(14,36,14,10,L,2)+R(43,26,6,8,L,1.5)+HL("M10 42v8"))

# ---------- LED ----------
I["pidsvitky-dlia-kalianu"]=(line("M32 6v7M15 11l4 6M49 11l-4 6M6 22l6 3M58 22l-6 3",3,O)
  +P("M8 36v7c0 6 11 10.5 24 10.5S56 49 56 43v-7",O)+E(32,36,24,10,L)+E(32,36,13,5,W)
  +C(13,36,1.6,O)+C(51,36,1.6,O)+C(20,43,1.6,O)+C(44,43,1.6,O)+C(32,45.5,1.6,O)+C(20,29.5,1.6,O)+C(44,29.5,1.6,O)+C(32,27,1.6,O)
  +HL("M13 46c3 2.5 6 3.5 9 4"))

# ---------- fork ----------
I["vydelky-dlia-tiutiunu"]=g("rotate(-45 32 32)", tube("M28 32H40",L,7)+line("M39 32L46 24H60M39 32H60M39 32L46 40H60",3)
  +R(2,26,28,12,O,6)+line("M10 26v12M16 26v12",1.8)+HL("M21 29.5h5"))

# ---------- wind cover ----------
dots="".join(C(x,y,1.5,K) for y in (24,30) for x in (20,26,32,38,44))
I["kovpaky-dlia-kalianu"]=(P("M14 16v34c0 4 8 7 18 7s18-3 18-7V16",L)
  +P("M14 38v12c0 4 8 7 18 7s18-3 18-7V38c0 4-8 7-18 7s-18-3-18-7z",O)
  +E(32,16,18,6,L)+E(32,16,11,3.5,K)+dots+HL("M18 44v7"))

# ---------- awl ----------
I["shyla-dlia-kalianu"]=g("rotate(30 32 32)", P("M32 2l2.2 26h-4.4z",L)+R(27,27,10,6,K,1.5)+R(23,33,18,27,O,7)+line("M23 42h18M23 51h18",1.8)+HL("M28 37v16"))

# ---------- other accessories ----------
I["inshi-aksesuary-dlia-kalianu"]=(P("M8 26l20-8 20 8v22l-20 8-20-8z",O)+P("M8 26l20 8 20-8",O)+line("M28 34v22",2.5)
  +P("M8 26l20-8 20 8-20 8z",L)+P("M15 23.2l20 8v6l-5 2v-6l-20-8z",O)
  +C(47,47,10,K)+line("M47 42v10M42 47h10",2.8,W)+HL("M12 32v12"))

# ---------- bong ----------
I["bonhy"]=(P("M26 9v20L12 50c-2.5 4 0 8 5 8h30c5 0 7.5-4 5-8L38 29V9z",L)
  +P("M14.2 46.5h35.6L52 50c2.5 4 0 8-5 8H17c-5 0-7.5-4-5-8z",O)
  +tube("M18 26L28 47",L)+P("M10 21h14l-4 7h-6z",O)
  +R(23,5,18,5,O,1.5)+HL("M30 14v12M22 42l3-5"))
I["shlify"]=g("rotate(-30 32 32)", P("M16 8h32l-9 15H25z",O)+E(32,8,16,3.5,L)+R(27,23,10,30,L,1)
  +line("M27 34h10M27 39h10M27 44h10M27 49h10",1.3,G)+line("M37 27h7",2.5)+HL("M21 12l4 6"))

# ---------- vaporizer ----------
I["vaporaizery"]=(smoke([29,35],8)+R(27,10,10,10,K,2.5)+R(19,18,26,40,O,8)+R(24,24,16,10,K,2)+line("M27 29h10",2,O)
  +C(32,44,4.5,L)+line("M27 52h10",2)+HL("M23 24v14"))

# ---------- grinder ----------
I["hryndery"]=(P("M10 26v22c0 5 10 9 22 9s22-4 22-9V26",O)
  +P("M10 35v5c0 5 10 9 22 9s22-4 22-9v-5c0 5-10 9-22 9s-22-4-22-9z",L)
  +E(32,26,22,9,L)+E(32,26,15,5.5,O)+line("M12 30.5v4M18 33v5M46 33v5M52 30.5v4",1.6)+HL("M14 44c2 3 5 4.5 8 5.5"))

# ---------- screens ----------
mesh=("<clipPath id='m'><circle cx='25' cy='27' r='16'/></clipPath><g clip-path='url(#m)' stroke='#4A4A4A' stroke-width='1.3'>"
      + "".join(f"<path d='M{x} 8v40'/>" for x in range(11,42,5)) + "".join(f"<path d='M6 {y}h40'/>" for y in range(13,44,5)) + "</g>")
I["sitky"]=(C(41,39,16,O)+C(41,39,10,O)+f'<circle cx="25" cy="27" r="17" fill="{L}"/>'+mesh+f'<circle cx="25" cy="27" r="17" {S} fill="none"/>'
  +f'<circle cx="25" cy="27" r="13.5" stroke="{D}" stroke-width="1.6" fill="none"/>'+HL("M47 50c2-1 3.5-3 4.5-5"))

# ---------- pipe ----------
I["trubky"]=(smoke([42,48],13)+P("M5 32l31 3v7l-31-3z",K)+R(2,30.5,6,9,L,2)
  +P("M35 22h20v15c0 10-4.5 17-10 17s-10-7-10-17z",O)+E(45,22,10,3.5,K)+HL("M39 31v10"))

# ---------- paper & cones ----------
I["papir-ta-konusy"]=(R(7,18,26,38,O,3)+R(7,13,26,9,L,2)+R(12,31,16,12,W,1.5)+line("M15 35h10M15 39h7",1.6)
  +P("M40 9h18l-7 47h-4z",W)+E(49,9,9,2.8,L)+P("M47 47h4l-.6 9h-2.8z",O)+HL("M10 26v24"))

# ---------- pods ----------
I["kartrydzhi"]=(P("M26 5h12l2 13H24z",K)+R(19,18,26,38,O,6)+R(25,24,14,24,W,3)
  +P("M25 38c3-2 5 2 7 0s5 2 7 0v7a3 3 0 0 1-3 3h-8a3 3 0 0 1-3-3z",O)+R(27,56,10,3,K,1)+HL("M22 24v14"))
I["pod-systemy"]=(R(27,4,10,7,K,2.5)+R(22,9,20,13,L,3)+R(18,20,28,38,O,8)+R(24,29,16,5,W,2.5)+C(32,45,4.5,K)+HL("M22 27v14"))

# ---------- coal types ----------
I["coal-walnut"]=(cube(14,24)+cube(22,33)
  +P("M44 14c10 0 15 10 15 21s-6 21-15 21-15-10-15-21 5-21 15-21z",O)
  +line("M44 14c-2.5 6 2.5 10 0 16s2.5 12 0 26",2.2)+line("M35 25c2.5 1 3.5 4 3.5 6M34 41c2.5-1 4.5 0 5 2.5M53 25c-2.5 1-3.5 4-3.5 6M54 41c-2.5-1-4.5 0-5 2.5",1.8)
  +HL("M33 34c0-5 1-9 3.5-11.5"))
I["coal-coconut"]=(cube(13,20)+cube(21,29)
  +P("M24 38a19 19 0 0 0 38 0z",O)+E(43,38,19,6.5,W)+E(43,38,12.5,4,L)
  +line("M30 47c3 3.5 6 5.5 10 6.5",2.2,"#fff"))
def svg(body): return f'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">{body}</svg>\n'
# ---------- v3 redraw (19.12, Nazar feedback): clearer bowl, kaloud, bong, accessory and new tiles ----------
import math
N={}
def cup(y): return P(f"M9 {y}c0 9 7 16 15 18v2h16v-2c8-2 15-9 15-18z",O)
N["chasha"]=(cup(14)+E(32,14,23,4.5,L)
  +line("M20 14h0M26 15.8h0M32 12.4h0M38 15.8h0M44 14h0",3.2)
  +R(27,34,10,22,O)+R(25.5,44,13,5,K,2)+HL("M14 20c1 4 3 7 6 9")+HL("M30.5 37v5"))
N["kalaudi"]=(heat([25,32,39],10)
  +cup(37)+R(27,57,10,4,O)
  +P("M13 20h38v13c0 2.5-8.5 4-19 4s-19-1.5-19-4z",L)+E(32,20,19,4,G)
  +R(17,24,5,8,O,1.5)+R(29.5,25,5,8,O,1.5)+R(42,24,5,8,O,1.5)
  +R(28,12,8,4.5,K,2)+HL("M14 42c1 3 3 5 6 6"))
_t="M23 48L29 10c1-4 5-4 6 0l6 38"
N["cat-accessory"]=(line(_t,6)+line(_t,2.4,G)
  +f'<polygon points="20,44 32,38 44,44 32,50" {f(O)}/>'
  +f'<polygon points="20,44 32,50 32,60 20,54" {f(O2)}/>'
  +f'<polygon points="32,50 44,44 44,54 32,60" {f(O3)}/>'
  +HL("M30 8.5c1-1 2.5-1 3.5 0"))
N["bonhy"]=(P("M26 6h12v26l12 18c2.5 4 0 8-5 8H19c-5 0-7.5-4-5-8l12-18z",L)
  +P("M17.5 45h29L50 50c2.5 4 0 8-5 8H19c-5 0-7.5-4-5-8z",O)
  +R(24,3,16,5,O,1.5)+line("M26 22h12",1.6,G)
  +tube("M10 30l13 17",L,6)+P("M4 25h12l-3 7H8z",O)
  +HL("M30 11v16M21 44l3-5"))
_pts=" ".join(f"{32+(28 if i%2==0 else 22.5)*math.cos(math.pi*2*i/24-math.pi/2):.1f},{32+(28 if i%2==0 else 22.5)*math.sin(math.pi*2*i/24-math.pi/2):.1f}" for i in range(24))
N["cat-new"]=(f'<polygon points="{_pts}" {f(O)}/>'
  +f'<circle cx="32" cy="32" r="17" fill="{W}" stroke="{D}" stroke-width="2"/>'
  +line("M19.5 37.5v-11l7 11v-11M35 26.5h-6v11h6M29 32h5M37.5 26.5l2.3 11 2.7-8 2.7 8 2.3-11",2.6))
I.update(N)

if __name__=="__main__":
    import os,sys
    out=sys.argv[1] if len(sys.argv)>1 else "design/category-icons/svg"; os.makedirs(out,exist_ok=True)
    for k,b in I.items(): open(f"{out}/{k}.svg","w").write(svg(b))
    print(len(I))
