# Pendant lamp for the RiffPad trailer. v1 = full lamp; v2 patch = wider, lower shade and longer cord.
import bpy, math, sys
out = sys.argv[sys.argv.index('--') + 1]
def clear():
    bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete()
    for m in list(bpy.data.materials): bpy.data.materials.remove(m)
def mat(name, rgb, rough=0.6, metal=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']; b.inputs['Base Color'].default_value = (*rgb, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    return m
def tag(o, rid): o['riffpadNodeId'] = rid; o.name = rid
def shade(radius, height, z, rid):
    # open cone shell with a rolled rim
    bpy.ops.mesh.primitive_cone_add(vertices=96, radius1=radius, radius2=0.045, depth=height, end_fill_type='NOTHING', location=(0, 0, z))
    o = bpy.context.object; tag(o, rid)
    sol = o.modifiers.new('thick', 'SOLIDIFY'); sol.thickness = 0.006
    bev = o.modifiers.new('bevel', 'BEVEL'); bev.width = 0.002; bev.segments = 2
    bpy.ops.object.shade_smooth()
    o.data.materials.append(mat('shade', (0.62, 0.17, 0.07), 0.5))
    bpy.ops.mesh.primitive_torus_add(major_radius=radius, minor_radius=0.006, major_segments=96, minor_segments=12, location=(0, 0, z - height / 2))
    rim = bpy.context.object; tag(rim, rid + '_rim'); rim.data.materials.append(mat('brass', (0.55, 0.38, 0.16), 0.35, 1.0)); bpy.ops.object.shade_smooth()
    rim.parent = o; rim.matrix_parent_inverse = o.matrix_world.inverted()
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.035, location=(0, 0, z - height * 0.18))
    bulb = bpy.context.object; tag(bulb, rid + '_bulb'); bulb.data.materials.append(mat('bulb', (1, 0.95, 0.82), 0.2)); bpy.ops.object.shade_smooth()
    bulb.parent = o; bulb.matrix_parent_inverse = o.matrix_world.inverted()
    return o
def cord(top, bottom, rid):
    length = top - bottom
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=0.004, depth=length, location=(0, 0, bottom + length / 2))
    o = bpy.context.object; tag(o, rid); o.data.materials.append(mat('cord', (0.06, 0.07, 0.08), 0.7)); return o
def canopy():
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=0.07, depth=0.03, location=(0, 0, 1.2))
    o = bpy.context.object; tag(o, 'canopy'); o.data.materials.append(mat('charcoal', (0.05, 0.055, 0.06), 0.55))
    bev = o.modifiers.new('bevel', 'BEVEL'); bev.width = 0.006; bev.segments = 3; bpy.ops.object.shade_smooth()
    return o
def export(path, objs):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
        for c in o.children: c.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_extras=True, export_apply=True, export_yup=True)

clear()
c = canopy(); s1 = shade(0.16, 0.22, 0.62, 'shade'); k1 = cord(1.185, 0.73, 'cord')
export(out + '/lamp-v1.glb', [c, s1, k1])
clear()
s2 = shade(0.26, 0.16, 0.42, 'shade_v2'); k2 = cord(1.185, 0.50, 'cord_v2')
export(out + '/lamp-v2-patch.glb', [s2, k2])
