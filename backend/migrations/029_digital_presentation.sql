-- One bounded, teacher-authored display snapshot per course; not a grade.
CREATE TABLE digital_presentation (
    course_id INTEGER PRIMARY KEY REFERENCES course(id),
    teacher_id INTEGER NOT NULL REFERENCES user(id),
    revision INTEGER NOT NULL CHECK(revision>0),
    active INTEGER NOT NULL CHECK(active IN (0,1)),
    frame_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
