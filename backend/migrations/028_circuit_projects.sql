-- 自由实验作品属于登录用户，不进入课程成绩或 Logisim 评测。
CREATE TABLE circuit_project (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES user(id),
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 80),
    document_json TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX circuit_project_owner ON circuit_project(owner_id, updated_at DESC);
