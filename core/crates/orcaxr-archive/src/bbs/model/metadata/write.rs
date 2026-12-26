use super::*;
impl Authoring<'_, '_> {
    pub(super) fn model_settings<W: Write, C: FnMut() -> bool>(
        &self,
        w: &mut xml::Writer<'_, W, C>,
    ) -> Result<(), Error> {
        w.literal("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<config>\n")?;
        for object in &self.model.objects {
            w.poll()?;
            if !object.volumes.iter().any(|v| v.mesh.is_some()) {
                continue;
            }
            w.literal(" <object id=\"")?;
            w.number(object.id as f64)?;
            w.literal("\">\n")?;
            value::text(w, "name", object.value.name.units(), 2)?;
            if let Some(slot) = object
                .value
                .filament_id
                .as_ref()
                .and_then(|id| self.model.slots.get(id.as_utf16()))
            {
                value::number(w, "extruder", *slot as f64, 2)?;
            }
            value::config(w, &object.value.config, 2, false)?;
            for volume in &object.volumes {
                w.poll()?;
                if volume.mesh.is_none() {
                    continue;
                }
                w.literal("  <part id=\"")?;
                w.number(volume.id as f64)?;
                w.literal("\" subtype=\"")?;
                w.literal(match volume.value.role {
                    VolumeRole::Model => "normal_part",
                    VolumeRole::ParameterModifier => "modifier_part",
                    VolumeRole::NegativeVolume => "negative_part",
                    VolumeRole::SupportEnforcer => "support_enforcer",
                    VolumeRole::SupportBlocker => "support_blocker",
                })?;
                w.literal("\">\n")?;
                value::text(w, "name", volume.value.name.units(), 3)?;
                value::static_start(w, "matrix", 3)?;
                w.transform(
                    &volume.value.transform,
                    [0.0, 0.0],
                    xml::MatrixOrder::RowMajor4,
                )?;
                value::end(w)?;
                if let Some(slot) = volume
                    .value
                    .filament_id
                    .as_ref()
                    .and_then(|id| self.model.slots.get(id.as_utf16()))
                {
                    value::number(w, "extruder", *slot as f64, 3)?;
                }
                value::config(w, &volume.value.config, 3, false)?;
                emboss::write(w, volume.value, &self.drawing_ids)?;
                w.literal("   <mesh_stat edges_fixed=\"0\" degenerate_facets=\"0\" facets_removed=\"0\" facets_reversed=\"0\" backwards_edges=\"0\"/>\n  </part>\n")?;
            }
            w.literal(" </object>\n")?;
        }
        let mut identify = 1usize;
        let mut objects = self.model.objects.iter().peekable();
        for (index, plate) in self.model.plates.iter().enumerate() {
            w.literal(" <plate>\n")?;
            value::number(w, "plater_id", plate.order.get() + 1.0, 2)?;
            value::text(w, "plater_name", plate.name.units(), 2)?;
            value::static_start(w, "locked", 2)?;
            match field(plate.config.value(), "locked") {
                None | Some(Value::Null) => w.literal("0")?,
                Some(v) => value::bbs(w, v, true)?,
            }
            value::end(w)?;
            value::number(w, "printable", if plate.printable { 1.0 } else { 0.0 }, 2)?;
            value::config(w, &plate.config, 2, true)?;
            while objects.peek().is_some_and(|o| o.plate_index == index) {
                let object = objects.next().unwrap();
                w.poll()?;
                if !object.volumes.iter().any(|v| v.mesh.is_some()) {
                    continue;
                }
                for (ii, _) in object.instances.iter().enumerate() {
                    w.literal("  <model_instance>\n")?;
                    value::number(w, "object_id", object.id as f64, 3)?;
                    value::number(w, "instance_id", ii as f64, 3)?;
                    value::number(w, "identify_id", identify as f64, 3)?;
                    identify = identify
                        .checked_add(1)
                        .filter(|n| *n as u64 <= 9_007_199_254_740_991)
                        .ok_or(Error::ResourceLimit)?;
                    w.literal("  </model_instance>\n")?;
                }
            }
            w.literal(" </plate>\n")?;
        }
        w.literal(" <assemble/>\n</config>\n")?;
        Ok(())
    }
    pub(super) fn layer_ranges<W: Write, C: FnMut() -> bool>(
        &self,
        w: &mut xml::Writer<'_, W, C>,
    ) -> Result<(), Error> {
        w.literal("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<objects>\n")?;
        const EXTRUDER: &[u16] = &[101, 120, 116, 114, 117, 100, 101, 114];
        fn option<W: Write, C: FnMut() -> bool>(
            w: &mut xml::Writer<'_, W, C>,
            key: &[u16],
            v: &Value,
        ) -> Result<(), Error> {
            w.literal("   <option opt_key=\"")?;
            w.attribute(key)?;
            w.literal("\">")?;
            value::bbs(w, v, false)?;
            w.literal("</option>\n")?;
            Ok(())
        }
        for (index, object) in self.model.objects.iter().enumerate() {
            w.poll()?;
            if object.value.layer_ranges.is_empty() {
                continue;
            }
            w.literal(" <object id=\"")?;
            w.number((index + 1) as f64)?;
            w.literal("\">\n")?;
            for range in object.value.layer_ranges.iter() {
                w.literal("  <range min_z=\"")?;
                w.number(range.min_z_mm.get())?;
                w.literal("\" max_z=\"")?;
                w.number(range.max_z_mm.get())?;
                w.literal("\">\n")?;
                let slot = range
                    .filament_id
                    .as_ref()
                    .and_then(|id| self.model.slots.get(id.as_utf16()));
                let mut pending = slot;
                let Value::Object(fields) = range.config.value() else {
                    return Err(Error::Attribute);
                };
                for (key, v) in fields {
                    if key.as_slice() >= EXTRUDER
                        && let Some(slot) = pending.take()
                    {
                        option(w, EXTRUDER, &Value::Number(*slot as f64))?;
                    }
                    if slot.is_some() && key.as_slice() == EXTRUDER {
                        continue;
                    }
                    option(w, key, v)?;
                }
                if let Some(slot) = pending {
                    option(w, EXTRUDER, &Value::Number(*slot as f64))?;
                }
                w.literal("  </range>\n")?;
            }
            w.literal(" </object>\n")?;
        }
        w.literal("</objects>\n")?;
        Ok(())
    }
    fn layer_events_mode(&self, plate: &ProjectPlate, events: &[&CustomGcode]) -> &'static str {
        let mut has_tool_change = false;
        let mut has_color_change = false;
        for entry in events {
            if let Some(event) = &entry.layer_event {
                match event.kind {
                    LayerEventType::ToolChange => has_tool_change = true,
                    LayerEventType::ColorChange => has_color_change = true,
                    _ => {}
                }
            }
        }
        if has_tool_change {
            return "MultiAsSingle";
        }
        if !has_color_change {
            return "MultiExtruder";
        }
        if self.model.slots.len() <= 1 {
            return "SingleExtruder";
        }
        let slots = &self.model.slots;
        let mut used = BTreeSet::new();
        fn record_optional(
            slots: &BTreeMap<&[u16], usize>,
            used: &mut BTreeSet<usize>,
            fid: &[u16],
        ) {
            if let Some(&slot) = slots.get(fid) {
                used.insert(slot);
            }
        }
        for object in plate.objects.iter() {
            let object_fid = object.filament_id.as_ref().map(|id| id.as_utf16());
            for volume in object.volumes.iter() {
                let effective = volume
                    .filament_id
                    .as_ref()
                    .map(|id| id.as_utf16())
                    .or(object_fid);
                let base_slot = effective.and_then(|id| slots.get(id).copied()).unwrap_or(1);
                used.insert(base_slot);
                if let Some(entries) = volume.annotations.color.compact() {
                    for entry in entries {
                        if let orcaxr_project::facets::PaintValue::Text(id) = &entry.value {
                            record_optional(slots, &mut used, id.as_ref());
                        }
                    }
                } else if let Some(Value::Array(rows)) = volume.annotations.color.raw() {
                    for row in rows {
                        if let Value::Object(fields) = row
                            && let Some(Value::String(id)) =
                                fields.get(&[118, 97, 108, 117, 101][..])
                        {
                            record_optional(slots, &mut used, id);
                        }
                    }
                }
                if let Some(channel) = volume
                    .annotations
                    .refinement
                    .as_ref()
                    .and_then(|r| r.get("color"))
                {
                    match channel {
                        orcaxr_project::model::RefinementChannel::Compact(encoding) => {
                            fn visit(
                                n: &orcaxr_project::facets::Node,
                                slots: &BTreeMap<&[u16], usize>,
                                used: &mut BTreeSet<usize>,
                            ) {
                                match n.kind() {
                                    orcaxr_project::facets::NodeKind::Leaf(
                                        orcaxr_project::facets::State::Assigned(
                                            orcaxr_project::facets::PaintValue::Text(id),
                                        ),
                                    ) => record_optional(slots, used, id.as_ref()),
                                    orcaxr_project::facets::NodeKind::Leaf(_) => {}
                                    orcaxr_project::facets::NodeKind::Split {
                                        children, ..
                                    } => {
                                        for child in children.iter() {
                                            visit(child, slots, used);
                                        }
                                    }
                                }
                            }
                            for split in encoding.splits() {
                                visit(&split.node, slots, &mut used);
                            }
                        }
                        orcaxr_project::model::RefinementChannel::Raw(raw) => {
                            fn visit_raw(
                                v: &Value,
                                slots: &BTreeMap<&[u16], usize>,
                                used: &mut BTreeSet<usize>,
                            ) {
                                let Value::Object(fields) = v else { return };
                                if let Some(Value::String(k)) =
                                    fields.get(&[107, 105, 110, 100][..])
                                {
                                    if k == &[115, 112, 108, 105, 116] {
                                        if let Some(Value::Array(children)) =
                                            fields.get(&[99, 104, 105, 108, 100, 114, 101, 110][..])
                                        {
                                            for child in children {
                                                visit_raw(child, slots, used);
                                            }
                                        }
                                    } else if k == &[108, 101, 97, 102]
                                        && let Some(Value::Object(st)) =
                                            fields.get(&[115, 116, 97, 116, 101][..])
                                        && let Some(Value::String(id)) =
                                            st.get(&[118, 97, 108, 117, 101][..])
                                    {
                                        record_optional(slots, used, id);
                                    }
                                }
                            }
                            if let Value::Object(fields) = raw.as_ref() {
                                if let Some(Value::Array(rows)) = fields.get(
                                    &[97, 115, 115, 105, 103, 110, 109, 101, 110, 116, 115][..],
                                ) {
                                    for row in rows {
                                        if let Value::Object(rf) = row
                                            && let Some(Value::String(id)) =
                                                rf.get(&[118, 97, 108, 117, 101][..])
                                        {
                                            record_optional(slots, &mut used, id);
                                        }
                                    }
                                }
                                if let Some(Value::Array(splits)) =
                                    fields.get(&[115, 112, 108, 105, 116, 115][..])
                                {
                                    for split in splits {
                                        if let Value::Object(sf) = split
                                            && let Some(node) = sf.get(&[110, 111, 100, 101][..])
                                        {
                                            visit_raw(node, slots, &mut used);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            for range in object.layer_ranges.iter() {
                if let Some(id) = &range.filament_id {
                    record_optional(slots, &mut used, id.as_utf16());
                }
            }
        }
        if used.len() <= 1 {
            "MultiAsSingle"
        } else {
            "MultiExtruder"
        }
    }
    pub(super) fn layer_events<W: Write, C: FnMut() -> bool>(
        &self,
        w: &mut xml::Writer<'_, W, C>,
    ) -> Result<(), Error> {
        w.literal("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<custom_gcodes_per_layer>\n")?;
        for (plate, events) in self.model.plates.iter().zip(&self.events) {
            w.poll()?;
            if events.is_empty() {
                continue;
            }
            w.literal("<plate>\n<plate_info id=\"")?;
            w.number(plate.order.get() + 1.0)?;
            w.literal("\"/>\n")?;
            for entry in events {
                let event = entry.layer_event.as_ref().unwrap();
                let (code, legacy) = match event.kind {
                    LayerEventType::ColorChange => (0.0, "M600"),
                    LayerEventType::Pause => (1.0, "M601"),
                    LayerEventType::ToolChange => (2.0, "tool_change"),
                    LayerEventType::Template => (3.0, ""),
                    LayerEventType::Custom => (4.0, ""),
                };
                let extruder = event
                    .tool_index
                    .map(Number::get)
                    .or_else(|| {
                        event
                            .filament_id
                            .as_ref()
                            .and_then(|id| self.model.slots.get(id.as_utf16()))
                            .map(|&slot| slot as f64)
                    })
                    .unwrap_or(1.0);
                w.literal("<layer top_z=\"")?;
                w.number(event.top_z_mm.get())?;
                w.literal("\" type=\"")?;
                w.number(code)?;
                w.literal("\" extruder=\"")?;
                w.number(extruder)?;
                w.literal("\" color=\"")?;
                w.attribute(event.color.as_ref().map_or(&[], Text::units))?;
                w.literal("\" extra=\"")?;
                if event.kind == LayerEventType::Custom {
                    w.attribute(entry.code.units())?;
                } else {
                    w.attribute(event.message.as_ref().map_or(&[], Text::units))?;
                }
                w.literal("\" gcode=\"")?;
                if event.kind == LayerEventType::Custom {
                    w.attribute(entry.code.units())?;
                } else {
                    w.literal(legacy)?;
                }
                w.literal("\"/>\n")?;
            }
            let mode = self.layer_events_mode(plate, events);
            w.literal("<mode value=\"")?;
            w.literal(mode)?;
            w.literal("\"/>\n</plate>\n")?;
        }
        w.literal("</custom_gcodes_per_layer>\n")?;
        Ok(())
    }
    pub(super) fn brim_ears<W: Write, C: FnMut() -> bool>(
        &self,
        w: &mut xml::Writer<'_, W, C>,
    ) -> Result<(), Error> {
        w.literal("brim_points_format_version=0\n")?;
        for (index, object) in self.model.objects.iter().enumerate() {
            w.poll()?;
            let Some(points) = &object.value.brim_ears else {
                continue;
            };
            if points.is_empty() {
                continue;
            }
            w.literal("object_id=")?;
            w.number((index + 1) as f64)?;
            w.literal("|")?;
            for (pi, point) in points.iter().enumerate() {
                for (i, value) in point
                    .position_mm
                    .iter()
                    .chain(std::iter::once(&point.head_front_radius_mm))
                    .enumerate()
                {
                    if pi != 0 || i != 0 {
                        w.literal(" ")?;
                    }
                    w.codec_bytes(
                        numbers::fixed6(value.get())
                            .map_err(xml::Error::Number)?
                            .as_bytes(),
                    )?;
                }
            }
            w.literal("\n")?;
        }
        Ok(())
    }
    pub(super) fn layer_heights<W: Write, C: FnMut() -> bool>(
        &self,
        w: &mut xml::Writer<'_, W, C>,
    ) -> Result<(), Error> {
        for (index, object) in self.model.objects.iter().enumerate() {
            w.poll()?;
            let Some(profile) = &object.value.layer_height_profile else {
                continue;
            };
            if profile.len() < 4 || !profile.len().is_multiple_of(2) {
                continue;
            }
            w.literal("object_id=")?;
            w.number((index + 1) as f64)?;
            w.literal("|")?;
            for (i, v) in profile.iter().enumerate() {
                if i != 0 {
                    w.literal(";")?;
                }
                w.codec_bytes(
                    numbers::fixed6(v.get())
                        .map_err(xml::Error::Number)?
                        .as_bytes(),
                )?;
            }
            w.literal("\n")?;
        }
        Ok(())
    }
}
