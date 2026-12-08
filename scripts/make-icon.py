import sys
from PIL import Image, ImageDraw
T='public/tiles/'
out=sys.argv[1]
K=8; N=128*K
def rr(size,r):
    m=Image.new('L',size,0); ImageDraw.Draw(m).rounded_rectangle((0,0,size[0]-1,size[1]-1),r,fill=255); return m
im=Image.new('RGBA',(N,N),(0,0,0,0))
bg=Image.new('RGBA',(120*K,120*K),'#4a3426'); im.paste(bg,(4*K,4*K),rr(bg.size,28*K))
C=48*K
def tile(letter,rot,x,y):
    t=Image.open(T+letter+'.png').convert('RGBA').rotate(rot).resize((C,C),Image.LANCZOS)
    im.paste(t,(x*K,y*K),rr((C,C),8*K))
tile('V',180,14,14)   # camino arriba -> derecha
tile('V',0,66,14)     # camino izquierda -> abajo
tile('E',-90,14,66)   # ciudad hacia el hueco
d=ImageDraw.Draw(im)
d.rounded_rectangle((66*K,66*K,114*K-1,114*K-1),8*K,fill='#ffd83a')
w=7*K
for a,b in (((90,78),(90,102)),((78,90),(102,90))):
    d.line((a[0]*K,a[1]*K,b[0]*K,b[1]*K),fill='#4a3426',width=w)
    for p in (a,b): d.ellipse((p[0]*K-w/2,p[1]*K-w/2,p[0]*K+w/2,p[1]*K+w/2),fill='#4a3426')
for s in (128,48,16):
    im.resize((s,s),Image.LANCZOS).save(f'{out}/icon{s}.png')
